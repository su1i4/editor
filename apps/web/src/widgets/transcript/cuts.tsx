'use client';

import type { Span } from '@editor/checks';
import { formatTimecode, type Tick } from '@editor/schema';
import { fillersOf, lengthOf, pausesOf, spansOfWords, union, type Said, type Transcripts } from '@editor/speech';
import { removeRanges } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { op } from '@/entities/document';
import { useEditor, useSequence } from '@/features/editor';
import { Button, Dialog } from '@/shared/ui';
import { tracksOf } from './index';

type Row = { key: string; at: Tick; text: ReactNode; spans: Span[]; group?: string };
type Props = { words: readonly Said[]; transcripts: Transcripts; background: readonly string[]; onClose: () => void };
const seconds = (t: Tick) => (t / 240_000).toFixed(1);
const SHOWN = 300;

/** Сначала список и сумма секунд, потом один шаг отмены. */
const plainSpans = (rows: Row[]) => rows.flatMap((r) => r.spans);
function CutList({ title, rows, join = plainSpans, off, setOff, words, background, label, onClose, children }: { title: string; rows: Row[]; /** Что вырезать за выбранные строки вместе: соседние слова уходят одним куском. */ join?: (rows: Row[]) => Span[]; off: ReadonlySet<string>; setOff: (next: Set<string>) => void; words: readonly Said[]; background: readonly string[]; label: (count: number) => string; onClose: () => void; children: ReactNode }) {
  const t = useTranslations('transcript');
  const s = useEditor();
  const { sequence } = useSequence();
  const on = rows.filter((r) => !off.has(r.key));
  const spans = useMemo(() => union(join(rows.filter((r) => !off.has(r.key)))), [rows, off, join]);
  const flip = (keys: string[], value: boolean) => { const next = new Set(off); for (const k of keys) if (value) next.delete(k); else next.add(k); setOff(next); };
  const groups = [...new Set(rows.map((r) => r.group))];
  return (
    <Dialog open title={title} onClose={onClose} wide>
      {children}
      <div className="max-h-[45vh] overflow-y-auto rounded-md border border-line" data-cuts>
        {!rows.length && <p className="p-6 text-center text-muted">{t('nothingFound')}</p>}
        {groups.map((g) => {
          const own = rows.filter((r) => r.group === g);
          const chosen = own.filter((r) => !off.has(r.key)).length;
          return (
            <section key={g ?? ''}>
              {own.length > 0 && (
                <label className="sticky top-0 flex items-center gap-2 bg-raised px-3 py-1.5 text-sm font-medium">
                  <input type="checkbox" checked={chosen === own.length} ref={(el) => { if (el) el.indeterminate = chosen > 0 && chosen < own.length; }} onChange={(e) => flip(own.map((r) => r.key), e.target.checked)} className="size-4 accent-accent" />
                  {g ? t(`kinds.${g}`) : t('everything')}<span className="text-muted tabular-nums">{chosen}/{own.length}</span>
                </label>
              )}
              <ul>
                {own.slice(0, SHOWN).map((r) => (
                  <li key={r.key} className="flex items-center gap-2 px-3 py-1 text-sm hover:bg-raised/60">
                    <input type="checkbox" aria-label={formatTimecode(r.at, sequence.fps)} checked={!off.has(r.key)} onChange={(e) => flip([r.key], e.target.checked)} className="size-4 accent-accent" />
                    <button type="button" className="text-muted tabular-nums hover:text-text hover:underline" onClick={() => s.seek(r.at)}>{formatTimecode(r.at, sequence.fps)}</button>
                    <span className="min-w-0 flex-1 truncate">{r.text}</span>
                    <span className="text-muted tabular-nums">{t('seconds', { n: seconds(lengthOf(r.spans)) })}</span>
                  </li>
                ))}
                {own.length > SHOWN && <li className="px-3 py-1.5 text-sm text-muted">{t('andMore', { count: own.length - SHOWN })}</li>}
              </ul>
            </section>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="mr-auto">{t('total', { count: on.length, seconds: seconds(lengthOf(spans)) })}</p>
        <Button onClick={onClose}>{t('close')}</Button>
        <Button variant="primary" disabled={!spans.length} onClick={() => { if (s.batch([op(removeRanges, { sequenceId: sequence.id, ranges: spans, trackIds: tracksOf(s, words), keep: [...background] })], label(on.length))) onClose(); }}>{t('cut')}</Button>
      </div>
    </Dialog>
  );
}

export function PausesDialog({ words, transcripts, background, onClose }: Props) {
  const t = useTranslations('transcript');
  const { sequence } = useSequence();
  const [min, setMin] = useState(0.8);
  const [keep, setKeep] = useState(0.2);
  const [off, setOff] = useState<Set<string>>(new Set());
  const rows = useMemo(() => pausesOf(sequence, words, transcripts, { min: Math.max(min, keep + 0.05) * 240_000, keep: keep * 240_000, background }).map((p): Row => {
    const next = words.findIndex((w) => w.from >= p.from);
    const before = words.slice(Math.max(0, (next < 0 ? words.length : next) - 3), next < 0 ? undefined : next).map((w) => w.text).join(' ');
    const after = next < 0 ? '' : words.slice(next, next + 3).map((w) => w.text).join(' ');
    return { key: String(p.from), at: p.from, spans: [{ from: p.from, to: p.to }], text: <>{before} <span className="text-accent">[{t('seconds', { n: seconds(p.whole) })}]</span> {after}</> };
  }), [sequence, words, transcripts, min, keep, background, t]);
  const field = (label: string, value: number, set: (v: number) => void, max: number) => (
    <label className="flex items-center gap-2">{label}<input type="number" min={0} max={max} step={0.1} value={value} onChange={(e) => { const v = Number(e.target.value); if (e.target.value !== '' && v >= 0 && v <= max) set(v); }} className="h-9 w-20 rounded border border-line bg-bg px-2" /></label>
  );
  return (
    <CutList title={t('pausesTitle')} rows={rows} off={off} setOff={setOff} words={words} background={background} label={(count) => t('pausesDone', { count })} onClose={onClose}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">{field(t('longer'), min, setMin, 60)}{field(t('leave'), keep, setKeep, 5)}</div>
      {background.length > 0 && <p className="text-sm text-muted">{t('background', { names: background.map((id) => sequence.tracks[id]?.name ?? '').join(', ') })}</p>}
    </CutList>
  );
}

export function FillersDialog({ words, transcripts, background, onClose }: Props) {
  const t = useTranslations('transcript');
  const { sequence } = useSequence();
  const found = useMemo(() => fillersOf(words, (id) => transcripts[id]?.language ?? 'ru'), [words, transcripts]);
  // Присказки бывают и по делу, поэтому сами не выбраны. «Э-э» и запинки выбраны.
  const [off, setOff] = useState<Set<string>>(() => new Set(found.filter((f) => f.kind === 'word').map((f) => String(f.from))));
  const rows = useMemo(() => found.map((f): Row => ({
    key: String(f.from), at: words[f.from]!.from, group: f.kind, spans: spansOfWords(words, Array.from({ length: f.to - f.from }, (_, k) => f.from + k), sequence),
    text: <>{words.slice(Math.max(0, f.from - 3), f.from).map((w) => w.text).join(' ')} <span className="text-accent">{f.text}</span> {words.slice(f.to, f.to + 3).map((w) => w.text).join(' ')}</>,
  })), [found, words, sequence]);
  const join = useCallback((chosen: Row[]) => {
    const keys = new Set(chosen.map((r) => r.key));
    return spansOfWords(words, found.filter((f) => keys.has(String(f.from))).flatMap((f) => Array.from({ length: f.to - f.from }, (_, k) => f.from + k)), sequence);
  }, [words, found, sequence]);
  return (
    <CutList title={t('fillersTitle')} rows={rows} join={join} off={off} setOff={setOff} words={words} background={background} label={(count) => t('fillersDone', { count })} onClose={onClose}>
      <p className="text-sm text-muted">{t('fillersHint')}</p>
    </CutList>
  );
}
