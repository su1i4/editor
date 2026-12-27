'use client';

import { COLOR_TAGS, SPEED_PRESET_KEYS, tagOf, type ColorTag, type Item, type MediaRef } from '@editor/schema';
import { applySpeedPreset, expand, interpretMedia, isFrozen, setSpeed, setSpeedCurve, setTime, usedOf } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEditor, useEditorState, useSequence } from '@/features/editor';
import { NumberField } from './controls';

const ROW = 'grid grid-cols-[1.25rem_7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm';
const chip = 'rounded border border-line px-2 py-0.5 hover:border-accent disabled:opacity-40 aria-pressed:border-accent aria-pressed:text-accent';

/** Скорость, кривая, обратный ход и промежуточные кадры (CL-04, CL-05, CL-06). Правим сразу картинку и её звук. */
export function TimeFields({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { sequence } = useSequence();
  const lines = useEditorState((x) => x.speedLines);
  const ids = expand(sequence, [item.id]).filter((i) => sequence.items[i]!.start === item.start);
  const keys = item.time.curve.keys;
  const frozen = isFrozen(item);
  const check = (label: string, on: boolean, set: (v: boolean) => void) => (
    <div className={ROW}><span /><label className="col-span-2 flex items-center gap-2 text-muted"><input type="checkbox" checked={on} disabled={readOnly || frozen} onChange={(e) => set(e.target.checked)} className="size-4 accent-accent" />{label}</label></div>
  );
  return (
    <>
      <div className={ROW}><span /><span className="text-muted">{t('speed')}</span>
        <div className="flex items-center gap-2">
          {frozen ? <span>{t('frozen')}</span> : (
            <NumberField label={t('speed')} value={(usedOf(item) / item.duration) * 100} min={1} max={10_000} step={1} digits={1} unit="%" disabled={readOnly || !!keys?.length} onDrag={(v) => s.tweak(setSpeed, { ids, speed: v / 100, ripple: false })} onCommit={(v) => void s.settle(setSpeed, { ids, speed: v / 100, ripple: false })} onCancel={() => void s.settle(null)} />
          )}
          {!frozen && <button type="button" aria-pressed={lines} onClick={() => s.ui.setState({ speedLines: !lines })} className={chip}>{t('speedOnClip')}</button>}
        </div>
      </div>
      {!frozen && (
        <div className={`${ROW} items-start`}><span /><span className="pt-0.5 text-muted">{t('speedCurve')}</span>
          <div className="flex flex-wrap gap-1">
            {SPEED_PRESET_KEYS.map((p) => <button key={p} type="button" disabled={readOnly} onClick={() => { if (s.run(applySpeedPreset, { ids, preset: p })) s.ui.setState({ speedLines: true }); }} className={chip}>{t(`speedPresets.${p}`)}</button>)}
            {!!keys?.length && <button type="button" disabled={readOnly} aria-pressed={keys.every((k) => k.interp === 'bezier')} onClick={() => { const soft = !keys.every((k) => k.interp === 'bezier'); s.run(setSpeedCurve, { ids, keys: keys.map((k) => (soft ? { t: k.t, v: k.v, interp: 'bezier' as const, out: { x: 0.42, y: 0 }, in: { x: 0.58, y: 1 } } : { t: k.t, v: k.v, interp: 'linear' as const })) }); }} className={chip}>{t('speedSmooth')}</button>}
            {!!keys?.length && <button type="button" disabled={readOnly} onClick={() => s.run(setSpeedCurve, { ids, keys: [] })} className={chip}>{t('speedFlat')}</button>}
            {lines && <p className="w-full text-xs text-muted">{t('speedHint')}</p>}
          </div>
        </div>
      )}
      {check(t('reverse'), item.time.reverse, (v) => s.run(setTime, { ids, reverse: v }))}
      {check(t('keepPitch'), item.time.keepPitch ?? true, (v) => s.run(setTime, { ids, keepPitch: v }))}
      <label className={ROW}><span /><span className="text-muted">{t('between')}</span>
        <select aria-label={t('between')} value={item.time.interpolation === 'flow' ? 'blend' : item.time.interpolation} disabled={readOnly || frozen} onChange={(e) => s.run(setTime, { ids, interpolation: e.target.value as 'blend' })} className="h-7 justify-self-start rounded bg-raised px-1">
          {(['nearest', 'blend'] as const).map((k) => <option key={k} value={k}>{t(`betweens.${k}`)}</option>)}
        </select>
      </label>
    </>
  );
}

/** CC-02: какая цветовая метка у файла и чем её заменить. */
export function ColorTagField({ mediaRef, readOnly }: { mediaRef: MediaRef; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const video = s.assetOf(mediaRef)?.meta?.video;
  if (!video || video.hdr) return video?.hdr ? <p className={ROW}><span /><span className="text-muted">{t('colorTag')}</span><span>HDR {video.hdr.toUpperCase()}</span></p> : null;
  return (
    <label className={ROW}><span /><span className="text-muted" title={t('colorTag')}>{t('colorTag')}</span>
      <select aria-label={t('colorTag')} value={mediaRef.interpretation.colorSpace ?? ''} disabled={readOnly} onChange={(e) => s.run(interpretMedia, { ids: [mediaRef.id], colorSpace: (e.target.value || null) as ColorTag | null })} className="h-7 min-w-0 rounded bg-raised px-1">
        <option value="">{t(video.matrix ? 'tagFromFile' : 'tagMissing', { name: t(`tags.${tagOf(video)}`) })}</option>
        {COLOR_TAGS.map((k) => <option key={k} value={k}>{t(`tags.${k}`)}</option>)}
      </select>
    </label>
  );
}
