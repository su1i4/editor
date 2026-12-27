import { EXPORT_FORMATS, type ProjectDoc, type ResolvedExport, type Tick } from '@editor/schema';
import { heardItems, shownItems } from './montage.js';
import { emptySpans } from './ranges.js';
import type { Problem, ProblemKey, Span } from './types.js';

/** uploading: файл ещё только в этом браузере, серверу его взять неоткуда. */
export type FileState = 'ready' | 'uploading' | 'missing';

/** Правила про сам файл и его настройки (EX-03, CH-14). Видны сразу, без чтения материала. */
export function checkExport({ doc, sequenceId, ranges, settings: s, stateOf }: { doc: ProjectDoc; sequenceId: string; ranges: Span[]; settings: ResolvedExport; stateOf: (mediaRefId: string) => FileState }): Problem[] {
  const seq = doc.sequences[sequenceId]!;
  const f = EXPORT_FORMATS[s.format];
  const picture = f.kind !== 'audio';
  const sound = f.kind === 'audio' || (f.audio !== null && s.sound);
  const inside = (c: { start: Tick; duration: Tick }) => ranges.some((r) => c.start < r.to && c.start + c.duration > r.from);
  const out: Problem[] = [];
  const stop = (key: ProblemKey, more: Partial<Problem> = {}, rule = 'EX') => out.push({ rule, key, level: 'stop', strict: 'stop', ...more });
  const warn = (key: ProblemKey, more: Partial<Problem> = {}, rule = 'EX') => out.push({ rule, key, level: 'warn', strict: 'warn', ...more });

  // Дорожка-форма сама не видна, но её файл нужен.
  const forms = new Set(Object.values(seq.items).flatMap((i) => (i.enabled && i.matte ? [i.matte.trackId] : [])));
  const shown = shownItems(seq);
  const heard = heardItems(seq);
  const seen = picture ? [...shown, ...Object.values(seq.items).filter((i) => i.enabled && forms.has(i.trackId))] : [];
  const used = new Set([...seen, ...(sound ? heard : [])].filter(inside).flatMap((i) => i.mediaRefId ?? []));
  for (const id of used) {
    const state = stateOf(id);
    const values = { name: doc.mediaRefs[id]?.name ?? '' };
    if (state === 'missing') stop('missing', { values }, 'CH-14');
    else if (state === 'uploading') stop('uploading', { values, runner: 'server' }, 'CH-14');
  }
  if (picture) {
    if (!s.alpha) {
      const gaps = ranges.flatMap((r) => emptySpans(shown, r.from, r.to));
      if (gaps.length) out.push({ rule: 'CH-01', key: 'gaps', level: 'warn', strict: 'stop', values: { count: gaps.length }, at: gaps[0]!.from });
    }
    const raw = shown.find((i) => inside(i) && i.effects.some((e) => e.enabled && e.type === 'removeBackground') && !Object.values(doc.mediaRefs).some((r) => r.matteOf === i.mediaRefId));
    if (raw) warn('personMissing', { at: raw.start, itemId: raw.id });
    if (s.width * s.height > seq.width * seq.height * 1.02) warn('upscale', { values: { width: seq.width, height: seq.height } });
    if (Math.abs(s.width / s.height / (seq.width / seq.height) - 1) > 0.01) warn(s.fit === 'fit' ? 'bars' : 'crop');
  }
  if (sound && !heard.some(inside)) out.push({ rule: 'EX', key: 'silent', level: f.kind === 'audio' ? 'stop' : 'warn', strict: 'stop' });
  if (f.kind === 'animation' && ranges.some((r) => r.to - r.from > 60 * 240_000)) warn('longAnimation');
  return out;
}
