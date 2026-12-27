'use client';

import { formatSrt, formatTimecode, formatVtt, defaultCaptionStyle, parseCaptions, type CaptionStyle, type Cue, type Item, type Track } from '@editor/schema';
import { addCaptionTrack, editCaption, mergeCaptions, removeItems, removeTrack, setCaptionTrack, splitCaption, endOf, trimItems, updateTrack } from '@editor/timeline';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, useEditorState, useSequence, type EditorSession } from '@/features/editor';
import { Button, FormError, Menu } from '@/shared/ui';
import { DecorFields, Num, PlateFields, Row, StyleFields } from '../inspector/style';

const LANGUAGES = ['ru', 'ky', 'en', 'kk', 'uz', 'tr', 'zh', 'de'];
const SELECT = 'h-8 min-w-0 rounded bg-raised px-1.5 text-sm';
const cuesOf = (items: Item[]): Cue[] => items.map((i) => ({ start: i.start, end: endOf(i), text: i.caption!.content, ...(i.caption!.speaker ? { speaker: i.caption!.speaker } : {}) }));
/** UTF-8, а старые SRT часто лежат в Windows-1251. */
const decode = (b: ArrayBuffer) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1251').decode(b); } };

export function saveCaptions(s: EditorSession, track: Track, kind: 'srt' | 'vtt'): void {
  const cues = cuesOf(Object.values(s.sequence.items).filter((i) => i.trackId === track.id && i.caption).sort((a, b) => a.start - b.start));
  const url = URL.createObjectURL(new Blob([kind === 'srt' ? formatSrt(cues) : formatVtt(cues)], { type: kind === 'srt' ? 'application/x-subrip' : 'text/vtt' }));
  Object.assign(document.createElement('a'), { href: url, download: `${s.sequence.name.replace(/[\\/:*?"<>|]/g, '_')}.${track.language ?? 'ru'}.${kind}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Субтитры (TX-21, TX-24): дорожки по языкам, список реплик, вид, файлы SRT и VTT. */
export function Captions({ workspaceId, readOnly }: { workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('titles');
  const locale = useLocale();
  const s = useEditor();
  const { sequence } = useSequence();
  const tracks = sequence.trackOrder.map((x) => sequence.tracks[x]!).filter((x) => x.kind === 'caption');
  const [chosen, setChosen] = useState<string | null>(null);
  const [look, setLook] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const track = tracks.find((x) => x.id === chosen) ?? tracks[0];
  const names = useMemo(() => new Intl.DisplayNames([locale], { type: 'language' }), [locale]);
  const nameOf = (l: string) => { try { const n = names.of(l) ?? l; return n[0]!.toUpperCase() + n.slice(1); } catch { return l; } };
  const add = (language: string, cues: Cue[] = []) => {
    const before = new Set(Object.keys(sequence.tracks));
    if (s.run(addCaptionTrack, { language, name: language.toUpperCase(), cues })) setChosen(Object.keys(s.sequence.tracks).find((x) => !before.has(x)) ?? null);
  };
  const load = async (files: FileList) => {
    setError(null);
    for (const f of files) {
      const cues = f.size < 20 * 1024 * 1024 ? parseCaptions(decode(await f.arrayBuffer())) : [];
      if (!cues.length) { setError(t('badCaptions', { name: f.name })); continue; }
      const language = /[._-]([a-z]{2})\.\w+$/i.exec(f.name)?.[1]?.toLowerCase();
      add(language && LANGUAGES.includes(language) ? language : (LANGUAGES.find((l) => l === 'ru' && !tracks.some((x) => x.language === l)) ?? 'en'), cues);
    }
  };
  const file = (
    <>
      {!readOnly && <Button variant="quiet" onClick={() => input.current!.click()}>{t('importCaptions')}</Button>}
      <input ref={input} type="file" accept=".srt,.vtt" multiple hidden onChange={(e) => { const f = e.target.files; if (f?.length) void load(f).finally(() => { if (input.current) input.current.value = ''; }); }} />
    </>
  );
  if (!track) {
    return (
      <div className="grid h-full content-center justify-items-center gap-3 p-6 text-center">
        <p className="text-sm text-muted">{t('noCaptions')}</p>
        {!readOnly && <Button onClick={() => add('ru')}>{t('newCaptions')}</Button>}
        {file}
        <FormError>{error}</FormError>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
        <select aria-label={t('captionTrack')} value={track.id} onChange={(e) => setChosen(e.target.value)} className={SELECT}>{tracks.map((x) => <option key={x.id} value={x.id}>{nameOf(x.language ?? 'ru')}</option>)}</select>
        <button type="button" aria-pressed={look} onClick={() => setLook(!look)} className="h-8 rounded px-2.5 text-sm text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text">{t('captionLook')}</button>
        <span className="flex-1" />
        <Menu label={t('captionMenu')} items={[
          ...(readOnly ? [] : [{ label: t('importCaptions'), onSelect: () => input.current!.click() }]),
          { label: t('saveSrt'), onSelect: () => saveCaptions(s, track, 'srt') }, { label: t('saveVtt'), onSelect: () => saveCaptions(s, track, 'vtt') },
          ...(readOnly ? [] : [
            ...LANGUAGES.filter((l) => !tracks.some((x) => x.language === l)).slice(0, 4).map((l) => ({ label: t('addLanguage', { name: nameOf(l) }), onSelect: () => add(l) })),
            { label: t('removeCaptions'), danger: true, onSelect: () => { const own = Object.values(s.sequence.items).filter((i) => i.trackId === track.id).map((i) => i.id); if (!own.length || s.run(removeItems, { ids: own, ripple: false })) s.run(removeTrack, { trackId: track.id }); } },
          ]),
        ]} />
        <span hidden>{file}</span>
      </div>
      <FormError>{error}</FormError>
      {look ? <Look track={track} workspaceId={workspaceId} readOnly={readOnly} nameOf={nameOf} many={tracks.length > 1} /> : <List key={track.id} track={track} readOnly={readOnly || track.locked} />}
    </div>
  );
}

function List({ track, readOnly }: { track: Track; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const { sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const items = useMemo(() => Object.values(sequence.items).filter((i) => i.trackId === track.id && i.caption).sort((a, b) => a.start - b.start), [sequence.items, track.id]);
  const box = useRef<HTMLUListElement>(null);
  const [now, setNow] = useState<string | null>(null);
  const latest = useRef(items);
  latest.current = items;
  // Реплика под плейхедом подсвечена. Во время игры список едет за ней.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const at = s.playhead;
      setNow(latest.current.find((i) => i.start <= at && endOf(i) > at)?.id ?? null);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [s]);
  useEffect(() => { if (now && s.state.playing.program) box.current?.querySelector(`[data-id="${now}"]`)?.scrollIntoView({ block: 'nearest' }); }, [now, s]);
  const picked = items.filter((i) => selection.has(i.id));
  return (
    <>
      <ul ref={box} className="min-h-0 flex-1 overflow-y-auto">
        {items.map((i, n) => <Line key={i.id} item={i} next={items[n + 1]} current={i.id === now} chosen={selection.has(i.id)} readOnly={readOnly} />)}
        {!items.length && <li className="p-6 text-center text-sm text-muted">{t('captionsEmpty')}</li>}
      </ul>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          <Button onClick={() => s.addCaption(track.id)}>{t('addCaption')}</Button>
          {picked.length > 1 && <Button variant="quiet" onClick={() => { if (s.run(mergeCaptions, { ids: picked.map((i) => i.id) })) s.select([picked[0]!.id]); }}>{t('mergeCaptions')}</Button>}
        </div>
      )}
    </>
  );
}

/** Одна реплика: время, текст, скорость чтения. Enter делит по курсору, Delete в конце склеивает со следующей. */
function Line({ item, next, current, chosen, readOnly }: { item: Item; next: Item | undefined; current: boolean; chosen: boolean; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const el = useRef<HTMLTextAreaElement>(null);
  const { content, speaker } = item.caption!;
  useEffect(() => { if (el.current && document.activeElement !== el.current) el.current.value = content; }, [content]);
  useEffect(() => { if (chosen && !content && document.activeElement?.tagName !== 'TEXTAREA') el.current?.focus(); }, [chosen, content]);
  const save = () => { const v = el.current!.value; if (v !== s.sequence.items[item.id]?.caption?.content) s.run(editCaption, { itemId: item.id, content: v }); };
  const rate = content.length / (item.duration / 240_000);
  const fps = s.sequence.fps;
  const edge = (e: 'start' | 'end') => (
    <button type="button" disabled={readOnly} title={t(e === 'start' ? 'startHere' : 'endHere')} onClick={() => { const at = s.frame; const delta = at - (e === 'start' ? item.start : endOf(item)); if (delta) s.run(trimItems, { ids: [item.id], edge: e, delta, ripple: false }); }} className="rounded px-1 tabular-nums hover:bg-raised disabled:hover:bg-transparent">{formatTimecode(e === 'start' ? item.start : endOf(item), fps)}</button>
  );
  return (
    <li data-id={item.id} className={`grid gap-1 border-b border-line px-3 py-2 ${chosen ? 'bg-raised/60' : ''} ${current ? 'shadow-[inset_3px_0_0] shadow-accent' : ''}`} onPointerDown={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); s.select([item.id], 'toggle'); } else if (!chosen) s.select([item.id]); }}>
      <div className="flex items-center gap-1 text-xs text-muted">
        {edge('start')}<span>–</span>{edge('end')}
        <span className={`ml-1 ${rate > 20 ? 'text-accent' : ''}`} title={t('readingSpeed')}>{t('perSecond', { count: Math.round(rate) })}</span>
        <input key={speaker ?? ''} aria-label={t('speaker')} placeholder={t('speaker')} defaultValue={speaker ?? ''} disabled={readOnly} maxLength={200} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (speaker ?? '')) s.run(editCaption, { itemId: item.id, speaker: v || null }); }} className="ml-auto w-24 rounded bg-transparent px-1 text-right hover:bg-raised focus:bg-bg" />
        <button type="button" aria-label={t('goTo')} title={t('goTo')} onClick={() => s.seek(item.start)} className="grid size-6 place-items-center rounded hover:bg-raised hover:text-text"><svg viewBox="0 0 10 10" className="size-2.5 fill-current" aria-hidden><path d="M2 1l6 4-6 4z" /></svg></button>
        {!readOnly && <button type="button" aria-label={t('removeCaption')} title={t('removeCaption')} onClick={() => void s.run(removeItems, { ids: [item.id], ripple: false })} className="grid size-6 place-items-center rounded hover:bg-raised hover:text-bad">×</button>}
      </div>
      <textarea
        ref={el} aria-label={t('captionText')} defaultValue={content} disabled={readOnly} maxLength={5000} rows={Math.min(4, Math.max(1, content.split('\n').length, Math.ceil(content.length / 42)))} className="w-full resize-none rounded bg-transparent px-1 hover:bg-raised focus:bg-bg"
        onFocus={() => s.select([item.id])} onBlur={save}
        onKeyDown={(e) => {
          const at = e.currentTarget.selectionStart;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            save();
            const text = s.sequence.items[item.id]?.caption?.content ?? '';
            if (text.slice(0, at).trim() && text.slice(at).trim()) { s.run(splitCaption, { itemId: item.id, char: at }); el.current!.value = s.sequence.items[item.id]?.caption?.content ?? ''; } else e.currentTarget.blur();
          } else if (e.key === 'Delete' && next && at === e.currentTarget.value.length) {
            e.preventDefault();
            save();
            if (s.run(mergeCaptions, { ids: [item.id, next.id] })) el.current!.value = s.sequence.items[item.id]?.caption?.content ?? '';
          } else if (e.key === 'Escape') e.currentTarget.blur();
        }}
      />
    </li>
  );
}

function Look({ track, workspaceId, readOnly, nameOf, many }: { track: Track; workspaceId: string; readOnly: boolean; nameOf: (l: string) => string; many: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const [all, setAll] = useState(true);
  const own = useEditorState((x) => x.draft);
  void own;
  const live = s.shown.tracks[track.id] ?? track;
  const c: CaptionStyle = live.captions ?? defaultCaptionStyle();
  const put = (style: Partial<CaptionStyle>, done: boolean) => { const args = { trackId: track.id, style, all: many && all }; if (done) s.settle(setCaptionTrack, args); else s.tweak(setCaptionTrack, args); };
  const base = { cancel: () => void s.settle(null), readOnly };
  return (
    <div className="grid min-h-0 flex-1 content-start gap-1.5 overflow-y-auto p-3">
      <Row label={t('language')}><select aria-label={t('language')} value={track.language ?? 'ru'} disabled={readOnly} onChange={(e) => { if (s.run(setCaptionTrack, { trackId: track.id, language: e.target.value })) s.run(updateTrack, { trackId: track.id, patch: { name: e.target.value.toUpperCase() } }); }} className={SELECT}>{[...new Set([...LANGUAGES, track.language ?? 'ru'])].map((l) => <option key={l} value={l}>{nameOf(l)}</option>)}</select></Row>
      {many && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-accent" />{t('allLanguages')}</label>}
      <Row label={t('dock')}><select aria-label={t('dock')} value={c.dock} disabled={readOnly} onChange={(e) => put({ dock: e.target.value as CaptionStyle['dock'] }, true)} className={SELECT}>{(['bottom', 'center', 'top'] as const).map((d) => <option key={d} value={d}>{t(`docks.${d}`)}</option>)}</select></Row>
      {c.dock !== 'center' && <Num {...base} label={t('margin')} value={c.margin} set={(margin, done) => put({ margin }, done)} min={0} max={50} unit="%" slider={[0, 30]} />}
      <Num {...base} label={t('blockWidth')} value={c.width} set={(width, done) => put({ width }, done)} min={10} max={100} step={1} unit="%" slider={[20, 100]} />
      <Row label={t('align')}><select aria-label={t('align')} value={c.align} disabled={readOnly} onChange={(e) => put({ align: e.target.value as CaptionStyle['align'] }, true)} className={SELECT}>{(['left', 'center', 'right'] as const).map((a) => <option key={a} value={a}>{t(`aligns.${a}`)}</option>)}</select></Row>
      <Num {...base} label={t('leading')} value={c.leading} k={100} set={(leading, done) => put({ leading }, done)} min={30} max={500} step={1} unit="%" slider={[70, 250]} />
      <StyleFields {...base} workspaceId={workspaceId} style={c.style} change={(patch, done) => put({ style: { ...c.style, ...patch } }, done)} />
      <h3 className="pt-2 text-sm font-medium">{t('decor')}</h3>
      <DecorFields {...base} decor={c.decor} set={(decor, done) => put({ decor }, done)} />
      <h3 className="pt-2 text-sm font-medium">{t('plate')}</h3>
      <PlateFields {...base} plate={c.plate} set={(plate, done) => put({ plate }, done)} />
    </div>
  );
}
