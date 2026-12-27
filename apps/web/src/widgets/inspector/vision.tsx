'use client';

import { effectDef, TRACK_MODES, type Effect, type Item, type Mask, type TrackMode } from '@editor/schema';
import type { FoundFace } from '@editor/engine';
import { removeTracker, setMaskTrack, setMany, setMatte, setStabilize } from '@editor/timeline';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { attachClip, attachEffect, coverFaces, findFaces, findPerson, pointParams, silhouetteShort, stabilize, trackMask, useEditor, useEditorState, useSequence, type Direction, type Vision } from '@/features/editor';
import { addSilhouette } from '@/features/upload';
import { Button } from '@/shared/ui';
import { NumberField, Slider } from './controls';

const ICON: Record<Exclude<Direction, 'both'>, string> = { back: 'M8 3 3 8l5 5zM13 3 8 8l5 5z', stepBack: 'M11 3 6 8l5 5zM3 3h1.500v10H3z', step: 'M5 3l5 5-5 5zM11.500 3H13v10h-1.500z', forward: 'M8 3l5 5-5 5zM3 3l5 5-5 5z' };
const pick = 'h-7 min-w-0 rounded bg-raised px-1 disabled:opacity-50';

/** Ход расчёта и отмена. */
export function Progress({ vision }: { vision: Vision }) {
  const t = useTranslations('look');
  const share = Math.floor((vision.done / Math.max(1, vision.total)) * 100);
  return (
    <div className="flex items-center gap-2 text-sm" data-vision={vision.kind}>
      <div role="progressbar" aria-label={t(`vision.${vision.kind}`)} aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} className="h-1.5 min-w-0 flex-1 overflow-hidden rounded bg-raised"><div className="h-full bg-accent" style={{ width: `${share}%` }} /></div>
      <span className="text-muted tabular-nums">{t('vision.frames', { done: vision.done, total: vision.total })}</span>
      <Button onClick={vision.stop}>{t('vision.stop')}</Button>
    </div>
  );
}

/** Трекинг одной маски (MK-05). */
export function MaskTrack({ item, mask: m, readOnly }: { item: Item; mask: Mask; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const vision = useEditorState((x) => x.vision);
  const retrack = useEditorState((x) => x.retrack === m.id);
  const [chosen, setChosen] = useState<TrackMode>(m.track?.mode ?? 'similarity');
  if (item.kind !== 'media') return null;
  if (vision?.maskId === m.id) return <div className="pl-2"><Progress vision={vision} /></div>;
  const go = (way: Direction) => void trackMask(s, item.id, m.id, chosen, way);
  const off = readOnly || !!vision;
  return (
    <div className="grid gap-1 pl-2 text-sm">
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-muted">{t('track')}</span>
        <select aria-label={t('trackMode')} value={chosen} disabled={off} onChange={(e) => setChosen(e.target.value as TrackMode)} className={pick}>{TRACK_MODES.map((k) => <option key={k} value={k}>{t(`trackModes.${k}`)}</option>)}</select>
        {(['back', 'stepBack', 'step', 'forward'] as const).map((k) => <button key={k} type="button" disabled={off} title={t(`trackWays.${k}`)} aria-label={t(`trackWays.${k}`)} onClick={() => go(k)} className="grid size-7 place-items-center rounded bg-raised hover:bg-raised-hover disabled:opacity-50"><svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden><path d={ICON[k]} /></svg></button>)}
        {m.track && !readOnly && <button type="button" onClick={() => s.run(setMaskTrack, { itemId: item.id, maskId: m.id, track: null })} className="px-1 text-muted hover:text-bad">{t('trackClear')}</button>}
      </div>
      {retrack && !off && <p className="flex flex-wrap items-center gap-2 rounded bg-accent/15 px-2 py-1">{t('retrack')}<Button onClick={() => go('forward')}>{t('retrackGo')}</Button></p>}
    </div>
  );
}

/** Точки на картинке и всё, что к ним можно привязать (MK-06), и лица (MK-08). */
export function Tracking({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const vision = useEditorState((x) => x.vision);
  const tracker = useEditorState((x) => (x.tracker?.itemId === item.id ? x.tracker : null));
  const busy = !!vision;
  const placing = tracker && 'placing' in tracker ? tracker : null;
  const others = Object.values(sequence.items).filter((i) => i.id !== item.id && i.kind !== 'adjustment' && sequence.tracks[i.trackId]?.kind === 'video' && !sequence.tracks[i.trackId]?.locked && i.start < item.start + item.duration && i.start + i.duration > item.start);
  const nameOf = (i: Item) => i.text?.content.split('\n')[0] || (i.shape ? t('trackShape') : doc.mediaRefs[i.mediaRefId ?? '']?.name) || i.id;
  return (
    <div className="grid gap-2 pl-7 text-sm">
      {vision?.itemId === item.id && vision.kind === 'points' && <Progress vision={vision} />}
      {!readOnly && !busy && (
        <div className="flex flex-wrap items-center gap-1">
          {[1, 2, 4].map((n) => <button key={n} type="button" aria-pressed={placing?.placing === n} onClick={() => s.ui.setState({ mask: null, tracker: placing?.placing === n ? null : { itemId: item.id, placing: n, spots: [] } })} className="h-7 rounded bg-raised px-2 hover:bg-raised-hover aria-pressed:text-accent">{t('trackPoints', { n })}</button>)}
        </div>
      )}
      {placing && <p className="text-muted">{t(`trackHint.${placing.placing as 1 | 2 | 4}`)}</p>}
      {item.trackers?.map((x) => {
        const shown = tracker && 'id' in tracker && tracker.id === x.id;
        const count = x.points.value.length / 2;
        const spots = count === 1 ? pointParams(item, effectDef) : [];
        return (
          <div key={x.id} className="grid gap-1 rounded bg-raised/40 p-1.5">
            <div className="flex items-center gap-2">
              <button type="button" aria-pressed={!!shown} title={t('trackShow')} onClick={() => s.ui.setState({ mask: null, tracker: shown ? null : { itemId: item.id, id: x.id } })} className="flex-1 truncate text-left aria-pressed:text-accent">{x.name}</button>
              {!readOnly && <button type="button" aria-label={t('trackRemove')} title={t('trackRemove')} onClick={() => { s.ui.setState({ tracker: null }); s.run(removeTracker, { itemId: item.id, trackerId: x.id }); }} className="grid size-6 place-items-center rounded text-muted hover:bg-raised hover:text-bad">×</button>}
            </div>
            <select aria-label={t('attach')} value="" disabled={readOnly || busy || !(others.length + spots.length)} onChange={(e) => {
              const [kind, id, param] = e.target.value.split('/');
              const to = kind === 'clip' ? sequence.items[id!] : undefined;
              const effect = item.effects.find((q) => q.id === id);
              if (to ? attachClip(s, item, x, to) : effect && attachEffect(s, item, x, effect, param!)) s.inform('vision.attached');
            }} className={pick}>
              <option value="">{t(others.length + spots.length ? 'attach' : 'attachNone')}</option>
              {others.map((i) => <option key={i.id} value={`clip/${i.id}`}>{nameOf(i)}</option>)}
              {spots.map(({ effect: q, param }) => <option key={`${q.id}${param}`} value={`effect/${q.id}/${param}`}>{t(`effects.${q.type}`)}: {t(`params.${param}`)}</option>)}
            </select>
          </div>
        );
      })}
      <Faces item={item} readOnly={readOnly} />
    </div>
  );
}

function Faces({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const vision = useEditorState((x) => x.vision);
  const [found, setFound] = useState<FoundFace[] | null>(null);
  const [marked, setMarked] = useState<ReadonlySet<number>>(new Set());
  const [type, setType] = useState<'gaussian' | 'mosaic'>('gaussian');
  if (vision?.itemId === item.id && vision.kind === 'faces') return <Progress vision={vision} />;
  if (readOnly) return null;
  const search = async () => { setFound(null); const faces = await findFaces(s, item.id); if (faces) { setFound(faces); setMarked(new Set()); } };
  const cover = (faces: FoundFace[]) => { if (coverFaces(s, s.sequence.items[item.id]!, faces, type)) setFound(null); };
  return (
    <div className="grid gap-2" data-faces>
      <div><Button disabled={!!vision} onClick={() => void search()}>{t('faces')}</Button></div>
      {found && !found.length && <p className="text-muted">{t('facesNone')}</p>}
      {found && found.length > 0 && (
        <>
          <p className="text-muted">{t('facesFound', { n: found.length })}</p>
          <div className="flex flex-wrap gap-1.5">
            {found.map((f, i) => (
              <button key={i} type="button" aria-pressed={marked.has(i)} aria-label={t('face', { n: i + 1 })} onClick={() => setMarked((m) => { const n = new Set(m); if (!n.delete(i)) n.add(i); return n; })} className="overflow-hidden rounded border-2 border-transparent aria-pressed:border-accent">
                {f.thumb ? <img src={f.thumb} alt="" className="size-14 object-cover" /> : <span className="grid size-14 place-items-center bg-raised">{i + 1}</span>}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <select aria-label={t('faceEffect')} value={type} onChange={(e) => setType(e.target.value as 'mosaic')} className={pick}>{(['gaussian', 'mosaic'] as const).map((k) => <option key={k} value={k}>{t(`effects.${k}`)}</option>)}</select>
            {marked.size === 0 ? <Button variant="primary" onClick={() => cover(found)}>{t('faceAll')}</Button> : <><Button variant="primary" onClick={() => cover(found.filter((_, i) => marked.has(i)))}>{t('faceMarked')}</Button><Button disabled={marked.size === found.length} onClick={() => cover(found.filter((_, i) => !marked.has(i)))}>{t('faceRest')}</Button></>}
          </div>
          <p className="text-muted">{t('faceCheck')}</p>
        </>
      )}
    </div>
  );
}

/** Удаление фона (MK-10): силуэт считается один раз и лежит отдельным файлом. */
export function Silhouette({ item, effect: e, workspaceId, readOnly }: { item: Item; effect: Effect; workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const queries = useQueryClient();
  const { doc } = useSequence();
  const vision = useEditorState((x) => x.vision);
  const [cpu, setCpu] = useState(false);
  const ready = !!doc.mediaRefs[String(e.params.matte?.value ?? '')];
  if (vision?.itemId === item.id && vision.kind === 'person') return <div className="pl-7"><Progress vision={vision} /></div>;
  const run = async () => {
    const r = await findPerson(s, item);
    if (!r) return;
    setCpu(r.device === 'cpu');
    const name = doc.mediaRefs[item.mediaRefId ?? '']?.name ?? 'clip';
    try {
      const id = await addSilhouette({ projectId: s.doc.projectId, workspaceId, store: s.doc, queries }, new File([r.file], `${name.slice(0, 200)}.matte.${r.file.type.endsWith('webm') ? 'webm' : 'mp4'}`, { type: r.file.type }), item.mediaRefId ?? item.id);
      // Пока считали, клип могли разрезать: силуэт нужен каждому куску.
      const same = Object.values(s.sequence.items).filter((i) => i.effects.some((x) => x.id === e.id));
      for (const i of same) s.run(setMany, { ids: [i.id], at: i.start, values: [{ path: ['effects', e.id, 'params', 'matte'], value: id }, { path: ['effects', e.id, 'params', 'from'], value: r.from }] });
    } catch { s.inform('vision.FAILED'); }
  };
  return (
    <div className="grid justify-items-start gap-1 pl-7 text-sm">
      {!ready && <p className="text-muted">{t('personHint')}</p>}
      {ready && silhouetteShort(s, item, e) && <p className="text-accent">{t('personShort')}</p>}
      {!readOnly && <Button variant={ready ? 'plain' : 'primary'} disabled={!!vision || item.kind !== 'media'} onClick={() => void run()}>{t(ready ? 'personAgain' : 'personGo')}</Button>}
      {cpu && <p className="text-muted">{t('personCpu')}</p>}
    </div>
  );
}

/** Форма с другой дорожки (CL-09). */
export function MatteFields({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { sequence } = useSequence();
  const tracks = sequence.trackOrder.map((id) => sequence.tracks[id]!).filter((x) => x.kind === 'video' && x.id !== item.trackId);
  const m = item.matte;
  const set = (more: Partial<NonNullable<Item['matte']>>) => s.run(setMatte, { itemId: item.id, matte: { trackId: m?.trackId ?? tracks[0]!.id, by: m?.by ?? 'alpha', inverted: m?.inverted ?? false, ...more } });
  return (
    <div className="grid grid-cols-[1.25rem_7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm">
      <span /><span className="truncate text-muted" title={t('matteHint')}>{t('matteTrack')}</span>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t('matteTrack')} title={t('matteHint')} value={m && sequence.tracks[m.trackId] ? m.trackId : ''} disabled={readOnly || !tracks.length} onChange={(e) => (e.target.value ? set({ trackId: e.target.value }) : s.run(setMatte, { itemId: item.id, matte: null }))} className={pick}>
          <option value="">{t('matteNone')}</option>{tracks.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        {m && <select aria-label={t('matteBy')} value={m.by} disabled={readOnly} onChange={(e) => set({ by: e.target.value as 'alpha' })} className={pick}>{(['alpha', 'luma'] as const).map((k) => <option key={k} value={k}>{t(`mattes.${k}`)}</option>)}</select>}
        {m && <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={m.inverted} disabled={readOnly} onChange={(e) => set({ inverted: e.target.checked })} className="size-4 accent-accent" />{t('invert')}</label>}
      </div>
    </div>
  );
}

const CALM: Omit<NonNullable<Item['stabilize']>, 'analysis'> = { mode: 'smooth', strength: 0.5, crop: 0.3, edges: 'zoom', rolling: 0 };
/** Стабилизация (CL-07): разбор один раз, дальше всё крутится сразу. */
export function Stabilize({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const vision = useEditorState((x) => x.vision);
  const v = item.stabilize;
  if (vision?.itemId === item.id && vision.kind === 'camera') return <div className="pl-7"><Progress vision={vision} /></div>;
  const set = (more: Partial<typeof CALM>, done = true) => { const args = { itemId: item.id, stabilize: { ...v!, ...more } }; if (done) s.settle(setStabilize, args); else s.tweak(setStabilize, args); };
  const row = 'grid grid-cols-[1.25rem_7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm';
  const number = (k: 'strength' | 'crop' | 'rolling') => {
    const f = { label: t(`steady.${k}`), disabled: readOnly, value: v![k] * 100, min: 0, max: 100, step: 1, onDrag: (x: number) => set({ [k]: x / 100 }, false), onCommit: (x: number) => set({ [k]: x / 100 }), onCancel: () => void s.settle(null) };
    return <div className={row}><span /><span className="truncate text-muted" title={t(`steadyHint.${k}`)}>{t(`steady.${k}`)}</span><div className="flex items-center gap-2"><NumberField {...f} digits={0} unit="%" /><Slider {...f} /></div></div>;
  };
  const choice = (k: 'mode' | 'edges', label: string, all: [string, string][]) => (
    <label className={row}><span /><span className="truncate text-muted">{label}</span><select aria-label={label} value={v![k]} disabled={readOnly} onChange={(e) => set({ [k]: e.target.value } as Partial<typeof CALM>)} className={`${pick} justify-self-start`}>{all.map(([x, name]) => <option key={x} value={x}>{name}</option>)}</select></label>
  );
  return (
    <div className="grid gap-1">
      {v && <>{choice('mode', t('steady.mode'), [['smooth', t('steadies.smooth')], ['tripod', t('steadies.tripod')]])}{v.mode === 'smooth' && number('strength')}{choice('edges', t('steady.edges'), [['zoom', t('steadies.zoom')], ['show', t('steadies.show')]])}{v.edges === 'zoom' && number('crop')}{number('rolling')}</>}
      {!readOnly && (
        <div className="flex flex-wrap gap-2 pl-7">
          <Button disabled={!!vision} onClick={() => { const { analysis: _old, ...now } = v ?? { ...CALM, analysis: '' }; void stabilize(s, item.id, now); }}>{t(v ? 'steadyAgain' : 'steadyGo')}</Button>
          {v && <Button onClick={() => s.run(setStabilize, { itemId: item.id, stabilize: null })}>{t('steadyOff')}</Button>}
        </div>
      )}
    </div>
  );
}
