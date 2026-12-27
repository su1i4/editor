import { EXPORT_FORMATS, type Asset, type ResolvedExport, type Sequence, type Tick } from '@editor/schema';
import { audioOf, hasSource, inputCanDecode, isAdjustment, matteId, missingFonts, sourceOfSpan, type FontBytes, type Luts, type Scene, type SourceSpec } from '@editor/engine';
import { emptySpans, type Range } from './ranges.mjs';

/** stop: с этим ролик не выйдет. warn: выйдет, но стоит посмотреть. */
export type Check = { key: string; level: 'stop' | 'warn'; values?: Record<string, string | number>; at?: Tick; runner?: 'browser' | 'server' };

/** Что видно сразу, без чтения файлов (EX-03). */
export function quickChecks(scene: Scene, ranges: Range[], s: ResolvedExport, seq: Sequence, assetOf: (refId: string) => Asset | undefined, sources: Record<string, SourceSpec>, nameOf: (refId: string) => string): Check[] {
  const out: Check[] = [];
  const f = EXPORT_FORMATS[s.format];
  const picture = f.kind !== 'audio';
  const inside = (c: { start: Tick; duration: Tick }) => ranges.some((r) => c.start < r.to && c.start + c.duration > r.from);
  const used = new Set([...(picture ? scene.layers.filter(hasSource) : []), ...(f.audio && (f.kind === 'audio' || s.sound) ? audioOf(scene) : [])].filter(inside).map(sourceOfSpan));
  for (const id of used) {
    const asset = assetOf(id);
    if (!sources[id]) out.push({ key: 'missing', level: 'stop', values: { name: nameOf(id) } });
    else if (!asset || asset.status === 'uploading') out.push({ key: 'uploading', level: 'stop', values: { name: nameOf(id) }, runner: 'server' });
  }
  if (picture) {
    if (!s.alpha) {
      const gaps = ranges.flatMap((r) => emptySpans(scene.layers.filter((l) => !isAdjustment(l) && !l.helper && !l.veiled), r.from, r.to));
      if (gaps.length) out.push({ key: 'gaps', level: 'warn', values: { count: gaps.length }, at: gaps[0]!.from });
    }
    const raw = scene.layers.find((l) => !l.helper && inside(l) && l.look?.effects.some((e) => e.type === 'removeBackground') && !scene.layers.some((h) => h.helper && h.id === matteId(l.id)));
    if (raw) out.push({ key: 'personMissing', level: 'warn', at: raw.start });
    if (s.width * s.height > seq.width * seq.height * 1.02) out.push({ key: 'upscale', level: 'warn', values: { width: seq.width, height: seq.height } });
    if (Math.abs(s.width / s.height / (seq.width / seq.height) - 1) > 0.01) out.push({ key: s.fit === 'fit' ? 'bars' : 'crop', level: 'warn' });
  }
  if ((f.kind === 'audio' || (f.audio && s.sound)) && !audioOf(scene).some(inside)) out.push({ key: 'silent', level: f.kind === 'audio' ? 'stop' : 'warn' });
  if (f.kind === 'animation' && ranges.some((r) => r.to - r.from > 60 * 240_000)) out.push({ key: 'longAnimation', level: 'warn' });
  return out;
}

/** Таблицу LUT удалили из пространства: эффект ничего не сделает, об этом говорим до экспорта. */
export function lutChecks(scene: Scene, luts: Luts): Check[] {
  const lost = scene.layers.find((l) => l.look?.effects.some((e) => e.type === 'lut' && e.params.lut?.value && !luts[String(e.params.lut.value)]));
  return lost ? [{ key: 'lutLost', level: 'warn', at: lost.start }] : [];
}

/** Шрифт из витрины не скачался: без него ролик выйдет не таким, как на экране. Свой удалённый уже заменён запасным. */
export function fontChecks(scene: Scene, fonts: FontBytes): Check[] {
  const lost = missingFonts(scene, fonts);
  if (!lost.length) return [];
  return [lost.some((k) => k.startsWith('g:')) ? { key: 'fontMissing', level: 'stop' } : { key: 'fontLost', level: 'warn' }];
}

/** Оригиналы, которые этот браузер не читает: вместо них пойдёт прокси, и об этом надо сказать. */
export async function proxyChecks(scene: Scene, sources: Record<string, SourceSpec>, nameOf: (refId: string) => string): Promise<Check[]> {
  const ids = [...new Set(scene.layers.filter(hasSource).map(sourceOfSpan))].filter((id) => sources[id] && !sources[id].image);
  const found = await Promise.all(ids.map(async (id): Promise<Check[]> => {
    const { original, proxy } = sources[id]!;
    if (original && (await inputCanDecode(original))) return [];
    return [{ key: proxy ? 'proxy' : 'unreadable', level: proxy ? 'warn' : 'stop', values: { name: nameOf(id) }, runner: 'browser' }];
  }));
  return found.flat();
}
