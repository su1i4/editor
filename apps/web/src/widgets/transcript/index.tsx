'use client';

import { formatTimecode, type Project } from '@editor/schema';
import { backgroundTracks, findWords, lengthOf, paragraphsOf, saidOn, spanOf, spansOfWords, type Paragraph, type Said } from '@editor/speech';
import { moveRange, nameVoices, removeRanges } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { op } from '@/entities/document';
import { useSpeech, useTranscripts } from '@/entities/speech';
import { useAiHidden } from '@/entities/assistant';
import { useEditor, useSequence, type EditorSession } from '@/features/editor';
import { SpeechJobs, TranscribeDialog, useSpeakable } from '@/features/speech';
import { Button, Menu, Spinner } from '@/shared/ui';
import { FillersDialog, PausesDialog } from './cuts';

/** Дорожки, где звучат эти слова. Остальные едут за ними, если у них включён sync lock. */
export const tracksOf = (s: EditorSession, words: readonly Said[]) => [...new Set(words.map((w) => s.sequence.items[w.itemId]?.trackId).filter((x) => x !== undefined))];

/** TX-30. Монтаж по тексту: расшифровка как документ. Удалил фразу, и её нет в ролике; переставил абзац, и клипы переехали. */
export function TranscriptPanel({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('transcript');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const hidden = useAiHidden(project.workspaceId);
  const speech = useSpeech(project.id);
  const { transcripts, loading } = useTranscripts(speech.data, doc.mediaRefs);
  const words = useMemo(() => saidOn(sequence, transcripts), [sequence, transcripts]);
  const paragraphs = useMemo(() => paragraphsOf(words), [words]);
  const background = useMemo(() => backgroundTracks(sequence, transcripts), [sequence, transcripts]);
  const all = useSpeakable(project, doc.mediaRefs);
  const files = useMemo(() => {
    const used = new Set(Object.values(sequence.items).map((i) => i.mediaRefId));
    return all.filter((r) => used.has(r.id) && !transcripts[r.id]);
  }, [all, sequence.items, transcripts]);
  const [dialog, setDialog] = useState<'transcribe' | 'pauses' | 'fillers' | null>(null);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const hits = useMemo(() => findWords(words, query), [words, query]);
  const [picked, setPicked] = useState<[number, number] | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(words);
  latest.current = words;
  useEffect(() => setPicked(null), [words]);

  const word = (n: number) => box.current?.querySelector<HTMLElement>(`[data-w="${n}"]`);
  // Слово под плейхедом подсвечиваем мимо React: иначе весь документ пересобирался бы на каждом слове.
  useEffect(() => {
    let [raf, was] = [0, -1];
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const list = latest.current;
      const at = s.playhead;
      let [lo, hi] = [0, list.length];
      while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]!.from <= at) lo = mid + 1; else hi = mid; }
      const now = lo - 1;
      const el = word(now);
      if (now === was && (!el || el.dataset.now)) return;
      word(was)?.removeAttribute('data-now');
      was = now;
      if (!el) return;
      el.dataset.now = '1';
      if (s.state.playing.program) el.scrollIntoView({ block: 'nearest' });
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [s]);
  const go = (n: number) => { const at = hits[(n + hits.length) % hits.length]; if (at === undefined) return; setHit((n + hits.length) % hits.length); s.seek(words[at]!.from); word(at)?.scrollIntoView({ block: 'center' }); };

  /** Выделение мышью и клавиатурой делает браузер, мы переводим его в номера слов. */
  const readSelection = (): [number, number] | null => {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !box.current || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const inside = [...box.current.querySelectorAll<HTMLElement>('[data-w]')].filter((el) => {
      if (!range.intersectsNode(el)) return false;
      // Граница выделения касается соседнего слова, но ни одной его буквы не захватывает.
      const own = document.createRange();
      own.selectNodeContents(el);
      return range.compareBoundaryPoints(Range.START_TO_END, own) > 0 && range.compareBoundaryPoints(Range.END_TO_START, own) < 0;
    });
    return inside.length ? [Number(inside[0]!.dataset.w), Number(inside.at(-1)!.dataset.w) + 1] : null;
  };
  useEffect(() => {
    const on = () => { const r = readSelection(); if (r || document.activeElement === box.current) setPicked(r); };
    document.addEventListener('selectionchange', on);
    return () => document.removeEventListener('selectionchange', on);
  }, []);

  const remove = (range: [number, number]) => {
    const numbers = Array.from({ length: range[1] - range[0] }, (_, k) => range[0] + k);
    const text = words.slice(...range).map((w) => w.text).join(' ');
    const ranges = spansOfWords(words, numbers, sequence);
    if (s.batch([op(removeRanges, { sequenceId: sequence.id, ranges, trackIds: tracksOf(s, words.slice(...range)), keep: background })], t('removed', { text: text.length > 60 ? `${text.slice(0, 60)}…` : text }))) { getSelection()?.removeAllRanges(); s.seek(ranges[0]!.from); }
  };
  /** to: перед каким абзацем поставить. */
  const move = (from: number, to: number) => {
    if (to === from || to === from + 1) return;
    const span = (p: Paragraph) => spanOf(words, p.from, p.to, sequence);
    const own = span(paragraphs[from]!);
    const at = to < paragraphs.length ? span(paragraphs[to]!).from : span(paragraphs.at(-1)!).to;
    const text = words.slice(paragraphs[from]!.from, paragraphs[from]!.from + 5).map((w) => w.text).join(' ');
    s.batch([op(moveRange, { sequenceId: sequence.id, ...own, at, trackIds: tracksOf(s, words.slice(paragraphs[from]!.from, paragraphs[from]!.to)), keep: background })], t('moved', { text }));
  };
  const voice = (p: Paragraph) => doc.mediaRefs[words[p.from]!.mediaRefId]?.voices?.[p.speaker] || t('voice', { n: p.speaker + 1 });
  const rename = (p: Paragraph, name: string) => {
    const id = words[p.from]!.mediaRefId;
    const names = Array.from({ length: Math.max(transcripts[id]!.speakers, p.speaker + 1) }, (_, k) => (k === p.speaker ? name.trim() : (doc.mediaRefs[id]!.voices?.[k] ?? '')));
    if (names[p.speaker] !== (doc.mediaRefs[id]!.voices?.[p.speaker] ?? '')) s.run(nameVoices, { id, names });
  };
  const many = Object.values(transcripts).some((x) => x.speakers > 1);
  const ready = Object.keys(transcripts).length > 0;
  const marked = useMemo(() => { const size = query.split(/\s+/).filter(Boolean).length; return new Set(hits.flatMap((h) => Array.from({ length: size }, (_, k) => h + k))); }, [hits, query]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-transcript>
      {ready && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          <input
            type="search" value={query} onChange={(e) => { setQuery(e.target.value); setHit(0); }} placeholder={t('search')} aria-label={t('search')} className="h-8 min-w-24 flex-1 rounded bg-bg px-2 text-sm"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? hit - 1 : s.playhead === words[hits[hit]!]?.from ? hit + 1 : hit); } }}
          />
          {query.trim() && <button type="button" className="text-sm text-muted tabular-nums hover:text-text" onClick={() => go(hit + 1)} title={t('next')}>{hits.length ? `${hit + 1}/${hits.length}` : t('nothing')}</button>}
          {!readOnly && <Button className="min-h-8 px-2.5 text-sm" disabled={!words.length} onClick={() => setDialog('pauses')}>{t('pauses')}</Button>}
          {!readOnly && <Button className="min-h-8 px-2.5 text-sm" disabled={!words.length} onClick={() => setDialog('fillers')}>{t('fillers')}</Button>}
          {!readOnly && !hidden && <Menu label={t('menu')} items={[{ label: t(files.length ? 'more' : 'again'), onSelect: () => setDialog('transcribe') }]} />}
        </div>
      )}
      <SpeechJobs project={project} refs={doc.mediaRefs} readOnly={readOnly} />
      {!ready ? (
        speech.isPending || loading ? <Spinner label={t('loading')} /> : (
          <div className="grid flex-1 content-center justify-items-center gap-3 p-6 text-center">
            <p className="max-w-sm text-sm text-muted">{t(all.length ? 'empty' : 'noMedia')}</p>
            {!readOnly && !hidden && all.length > 0 && <Button variant="primary" onClick={() => setDialog('transcribe')}>{t('transcribe')}</Button>}
          </div>
        )
      ) : (
        <div
          ref={box} tabIndex={0} role="document" aria-label={t('document')} className="min-h-0 flex-1 overflow-y-auto px-3 py-2 leading-7 outline-none"
          onKeyDown={(e) => { if ((e.key === 'Delete' || e.key === 'Backspace') && picked && !readOnly && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); e.stopPropagation(); remove(picked); } }}
          onClick={(e) => { const el = (e.target as HTMLElement).closest<HTMLElement>('[data-w]'); if (el && getSelection()?.isCollapsed) s.seek(words[Number(el.dataset.w)]!.from); }}
        >
          {!words.length && <p className="py-8 text-center text-sm text-muted">{t('noWords')}</p>}
          {paragraphs.map((p, n) => (
            <div
              key={`${words[p.from]!.itemId}/${words[p.from]!.index}`} data-p={n} className={`group grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1 border-t-2 py-1 [contain-intrinsic-size:auto_6rem] [content-visibility:auto] ${drop === n && drag !== null ? 'border-accent' : 'border-transparent'}`}
              onDragOver={(e) => { if (drag === null) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setDrop(e.clientY > r.top + r.height / 2 ? n + 1 : n); }}
              onDrop={(e) => { e.preventDefault(); if (drag !== null && drop !== null) move(drag, drop); setDrag(null); setDrop(null); }}
            >
              <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                {!readOnly && paragraphs.length > 1 && (
                  // Не button: Firefox кнопки не перетаскивает.
                  <span
                    role="button" tabIndex={0} draggable aria-label={t('drag')} title={t('drag')} className="grid h-7 w-5 cursor-grab place-items-center rounded text-muted hover:bg-raised"
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); setDrag(n); }} onDragEnd={() => { setDrag(null); setDrop(null); }}
                    onKeyDown={(e) => { const by = { ArrowUp: -1, ArrowDown: 2 }[e.key]; if (by && n + by >= 0 && n + by <= paragraphs.length) { e.preventDefault(); e.stopPropagation(); move(n, n + by); } }}
                  ><svg viewBox="0 0 8 12" className="h-3 fill-current" aria-hidden><path d="M1 1h2v2H1zm4 0h2v2H5zM1 5h2v2H1zm4 0h2v2H5zM1 9h2v2H1zm4 0h2v2H5z" /></svg></span>
                )}
              </div>
              <div>
                {(many || n === 0 || p.start - paragraphs[n - 1]!.end > 720_000) && (
                  <p className="flex select-none items-baseline gap-2 text-xs text-muted">
                    {many && <input key={voice(p)} aria-label={t('voiceName')} defaultValue={voice(p)} disabled={readOnly} maxLength={200} onBlur={(e) => rename(p, e.target.value === t('voice', { n: p.speaker + 1 }) ? '' : e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }} className="max-w-60 min-w-12 rounded bg-transparent font-medium [field-sizing:content] text-text hover:bg-raised focus:bg-bg" />}
                    <span className="tabular-nums">{formatTimecode(p.start, sequence.fps)}</span>
                  </p>
                )}
                <Text words={words} from={p.from} to={p.to} marked={marked} current={hits[hit] ?? -1} />
              </div>
            </div>
          ))}
          {drop === paragraphs.length && drag !== null && <div className="border-t-2 border-accent" />}
        </div>
      )}
      {picked && !readOnly && (
        <div className="flex items-center gap-2 border-t border-line px-3 py-2 text-sm">
          <span className="flex-1 text-muted">{t('picked', { count: picked[1] - picked[0], seconds: (lengthOf(spansOfWords(words, Array.from({ length: picked[1] - picked[0] }, (_, k) => picked[0] + k), sequence)) / 240_000).toFixed(1) })}</span>
          <Button onMouseDown={(e) => e.preventDefault()} onClick={() => remove(picked)}>{t('remove')}</Button>
        </div>
      )}
      <TranscribeDialog project={project} files={files} all={all} open={dialog === 'transcribe'} onClose={() => setDialog(null)} />
      {dialog === 'pauses' && <PausesDialog words={words} transcripts={transcripts} background={background} onClose={() => setDialog(null)} />}
      {dialog === 'fillers' && <FillersDialog words={words} transcripts={transcripts} background={background} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Абзац. Пересобирается, только когда поменялись его слова или поиск. */
const Text = memo(function Text({ words, from, to, marked, current }: { words: readonly Said[]; from: number; to: number; marked: ReadonlySet<number>; current: number }) {
  return (
    <p>
      {words.slice(from, to).map((w, k) => {
        const n = from + k;
        return (
          <span key={n}>
            <span data-w={n} className={`cursor-text rounded-sm data-[now]:bg-accent/35 ${w.extra ? 'text-muted italic' : ''} ${marked.has(n) ? (current === n ? 'bg-accent text-on-accent' : 'bg-accent/20') : ''}`}>{w.text}</span>{' '}
          </span>
        );
      })}
    </p>
  );
}, (a, b) => a.words === b.words && a.from === b.from && a.to === b.to && a.marked === b.marked && a.current === b.current);
