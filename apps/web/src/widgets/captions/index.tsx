'use client';

import { captionFaults, captionRules, type CaptionRules } from '@editor/checks';
import { formatSrt, formatTimecode, formatVtt, defaultCaptionStyle, parseCaptions, tokensOf, type CaptionStyle, type Cue, type Item, type Project, type Track } from '@editor/schema';
import { addCaptionTrack, editCaption, mergeCaptions, removeItems, removeTrack, setCaptionTrack, splitCaption, endOf, trimItems, updateTrack } from '@editor/timeline';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAiHidden } from '@/entities/assistant';
import { useEditor, useEditorState, useSequence, type EditorSession } from '@/features/editor';
import { Button, FormError, Menu } from '@/shared/ui';
import { AutoCaptions } from './auto';
import { RuleFields } from './rule-fields';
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
export function Captions({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const { workspaceId } = project;
  const hidden = useAiHidden(workspaceId);
  const [auto, setAuto] = useState(false);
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
        {!readOnly && !hidden && <Button variant="primary" onClick={() => setAuto(true)}>{t('autoCaptions')}</Button>}
        {!readOnly && <Button onClick={() => add('ru')}>{t('newCaptions')}</Button>}
        <AutoCaptions project={project} open={auto} onClose={() => setAuto(false)} onMade={setChosen} />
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
          ...(readOnly || hidden ? [] : [{ label: t('autoCaptions'), onSelect: () => setAuto(true) }]), ...(readOnly ? [] : [{ label: t('importCaptions'), onSelect: () => input.current!.click() }]),
          { label: t('saveSrt'), onSelect: () => saveCaptions(s, track, 'srt') }, { label: t('saveVtt'), onSelect: () => saveCaptions(s, track, 'vtt') },
          ...(readOnly ? [] : [
            ...LANGUAGES.filter((l) => !tracks.some((x) => x.language === l)).slice(0, 4).map((l) => ({ label: t('addLanguage', { name: nameOf(l) }), onSelect: () => add(l) })),
            { label: t('removeCaptions'), danger: true, onSelect: () => { const own = Object.values(s.sequence.items).filter((i) => i.trackId === track.id).map((i) => i.id); if (!own.length || s.run(removeItems, { ids: own, ripple: false })) s.run(removeTrack, { trackId: track.id }); } },
          ]),
        ]} />
        <span hidden>{file}</span>
        <AutoCaptions project={project} open={auto} onClose={() => setAuto(false)} onMade={setChosen} />
      </div>
      <FormError>{error}</FormError>
      {look ? <LookFields track={track} workspaceId={workspaceId} readOnly={readOnly} nameOf={nameOf} many={tracks.length > 1} /> : <List key={track.id} track={track} readOnly={readOnly || track.locked} />}
    </div>
  );
}

function List({ track, readOnly }: { track: Track; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const { sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const items = useMemo(() => Object.values(sequence.items).filter((i) => i.trackId === track.id && i.caption).sort((a, b) => a.start - b.start), [sequence.items, track.id]);
  const faults = useMemo(() => items.map((i, n) => captionFaults(i, items[n + 1], sequence)), [items, sequence]);
  const broken = faults.filter((f) => f.length).length;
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
      {broken > 0 && <p className="border-b border-line px-3 py-1.5 text-xs text-accent" role="status">{t('broken', { count: broken, total: items.length })}</p>}
      <ul ref={box} className="min-h-0 flex-1 overflow-y-auto">
        {items.map((i, n) => <Line key={i.id} item={i} faults={faults[n]!} next={items[n + 1]} current={i.id === now} chosen={selection.has(i.id)} readOnly={readOnly} />)}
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
function Line({ item, faults, next, current, chosen, readOnly }: { item: Item; /** Какие правила читаемости нарушены (TX-22). */ faults: string[]; next: Item | undefined; current: boolean; chosen: boolean; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const el = useRef<HTMLTextAreaElement>(null);
  const { content, speaker } = item.caption!;
  useEffect(() => { if (el.current && document.activeElement !== el.current) el.current.value = content; }, [content]);
  useEffect(() => { if (chosen && !content && document.activeElement?.tagName !== 'TEXTAREA') el.current?.focus(); }, [chosen, content]);
  const save = () => { const v = el.current!.value; if (v !== s.sequence.items[item.id]?.caption?.content) s.run(editCaption, { itemId: item.id, content: v }); };
  /** TX-23. Выделяет слово, на котором стоит курсор, или снимает выделение. Курсора нет: первое слово. */
  const mark = () => {
    save();
    const c = s.sequence.items[item.id]?.caption;
    if (!c) return;
    const at = el.current!.selectionStart;
    const n = Math.max(0, tokensOf(c.content).findIndex((x) => at <= x.to));
    const keys = c.keys ?? [];
    s.run(editCaption, { itemId: item.id, keys: keys.includes(n) ? keys.filter((k) => k !== n) : [...keys, n] });
  };
  const rate = content.length / (item.duration / 240_000);
  const fps = s.sequence.fps;
  const edge = (e: 'start' | 'end') => (
    <button type="button" disabled={readOnly} title={t(e === 'start' ? 'startHere' : 'endHere')} onClick={() => { const at = s.frame; const delta = at - (e === 'start' ? item.start : endOf(item)); if (delta) s.run(trimItems, { ids: [item.id], edge: e, delta, ripple: false }); }} className="rounded px-1 tabular-nums hover:bg-raised disabled:hover:bg-transparent">{formatTimecode(e === 'start' ? item.start : endOf(item), fps)}</button>
  );
  return (
    <li data-id={item.id} className={`grid gap-1 border-b border-line px-3 py-2 ${chosen ? 'bg-raised/60' : ''} ${current ? 'shadow-[inset_3px_0_0] shadow-accent' : ''}`} onPointerDown={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); s.select([item.id], 'toggle'); } else if (!chosen) s.select([item.id]); }}>
      <div className="flex items-center gap-1 text-xs text-muted">
        {edge('start')}<span>–</span>{edge('end')}
        <span className={`ml-1 ${faults.includes('fast') ? 'text-accent' : ''}`} title={t('readingSpeed')}>{t('perSecond', { count: Math.round(rate) })}</span>
        <input key={speaker ?? ''} aria-label={t('speaker')} placeholder={t('speaker')} defaultValue={speaker ?? ''} disabled={readOnly} maxLength={200} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (speaker ?? '')) s.run(editCaption, { itemId: item.id, speaker: v || null }); }} className="ml-auto w-24 rounded bg-transparent px-1 text-right hover:bg-raised focus:bg-bg" />
        {!readOnly && <button type="button" aria-label={t('markWord')} title={t('markWord')} onMouseDown={(e) => e.preventDefault()} onClick={mark} className="grid size-6 place-items-center rounded hover:bg-raised hover:text-text">★</button>}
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
      {(faults.length > 0 || !!item.caption!.keys?.length) && (
        <p className="flex flex-wrap gap-x-3 px-1 text-xs">
          {faults.map((f) => <span key={f} className="text-accent" data-fault={f}>{t(`faults.${f}`)}</span>)}
          {!!item.caption!.keys?.length && <span className="text-muted">★ {tokensOf(content).filter((_, k) => item.caption!.keys!.includes(k)).map((x) => x.text).join(', ')}</span>}
        </p>
      )}
    </li>
  );
}

/** null убирает настройку. */
type Look = Partial<Omit<CaptionStyle, 'active' | 'keywords' | 'rules'>> & { [K in 'active' | 'keywords' | 'rules']?: CaptionStyle[K] | null };
function LookFields({ track, workspaceId, readOnly, nameOf, many }: { track: Track; workspaceId: string; readOnly: boolean; nameOf: (l: string) => string; many: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const [all, setAll] = useState(true);
  const own = useEditorState((x) => x.draft);
  void own;
  const live = s.shown.tracks[track.id] ?? track;
  const c: CaptionStyle = live.captions ?? defaultCaptionStyle();
  const put = (style: Look, done: boolean) => { const args = { trackId: track.id, style, all: many && all }; if (done) s.settle(setCaptionTrack, args); else s.tweak(setCaptionTrack, args); };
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
      <Highlight c={c} readOnly={readOnly} put={(style) => put(style, true)} speakers={[...new Set(Object.values(s.sequence.items).flatMap((i) => (i.trackId === track.id && i.caption?.speaker ? [i.caption.speaker] : [])))]} />
      <Rules rules={c.rules ?? captionRules(s.sequence)} own={!!c.rules} readOnly={readOnly} put={(rules) => put({ rules: rules ?? null }, true)} />
    </div>
  );
}

const COLOR = 'h-8 w-12 rounded border border-line bg-bg disabled:opacity-50';
/** TX-23. Слово, которое звучит, выделенные слова, цвет каждого говорящего. */
function Highlight({ c, readOnly, put, speakers }: { c: CaptionStyle; readOnly: boolean; put: (style: Look) => void; speakers: string[] }) {
  const t = useTranslations('titles');
  const { active, keywords } = c;
  const tint = (label: string, value: string, set: (v: string) => void) => <Row label={label}><input key={value} type="color" aria-label={label} defaultValue={value} disabled={readOnly} onBlur={(e) => { if (e.target.value !== value) set(e.target.value); }} className={COLOR} /></Row>;
  const check = (label: string, on: boolean, set: (v: boolean) => void) => <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on} disabled={readOnly} onChange={(e) => set(e.target.checked)} className="size-4 accent-accent" />{label}</label>;
  return (
    <>
      <h3 className="pt-2 text-sm font-medium">{t('highlight')}</h3>
      {check(t('activeWord'), !!active, (on) => put({ active: on ? { color: '#ffd54a', box: null, scale: 1 } : null }))}
      {active && (
        <>
          {tint(t('activeColor'), active.color, (color) => put({ active: { ...active, color } }))}
          {check(t('activeBox'), active.box !== null, (on) => put({ active: { ...active, box: on ? '#d6336c' : null } }))}
          {active.box !== null && tint(t('boxColor'), active.box, (box) => put({ active: { ...active, box } }))}
          <Row label={t('activeScale')}><select aria-label={t('activeScale')} value={active.scale} disabled={readOnly} onChange={(e) => put({ active: { ...active, scale: Number(e.target.value) } })} className={SELECT}>{[...new Set([1, 1.1, 1.2, 1.35, active.scale])].sort().map((k) => <option key={k} value={k}>{Math.round(k * 100)}%</option>)}</select></Row>
          <p className="text-xs text-muted">{t('activeHint')}</p>
        </>
      )}
      {check(t('keywords'), !!keywords, (on) => put({ keywords: on ? { color: '#7ee081', weight: 900 } : null }))}
      {keywords && tint(t('keywordColor'), keywords.color, (color) => put({ keywords: { ...keywords, color } }))}
      {speakers.map((name) => <div key={name}>{tint(name, c.speakers?.[name] ?? '#ffffff', (color) => put({ speakers: { ...c.speakers, [name]: color } }))}</div>)}
    </>
  );
}

/** TX-22. */
function Rules({ rules, own, readOnly, put }: { rules: CaptionRules; own: boolean; readOnly: boolean; put: (rules: CaptionRules | undefined) => void }) {
  const t = useTranslations('titles');
  return (
    <>
      <h3 className="flex items-center gap-2 pt-2 text-sm font-medium">{t('rules')}{own && !readOnly && <button type="button" className="text-xs font-normal text-muted hover:text-text hover:underline" onClick={() => put(undefined)}>{t('rulesReset')}</button>}</h3>
      <RuleFields rules={rules} readOnly={readOnly} put={put} />
    </>
  );
}
