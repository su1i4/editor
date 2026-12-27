'use client';

import { SOUND_TRANSITIONS, TRANSITION_ALIGNS, transitionDef, VIDEO_TRANSITIONS, type Transition, type TransitionType } from '@editor/schema';
import { alignOf, removeTransitions, setTransitionParam, updateTransition } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { isSound, savePrefs, useEditor, useSequence } from '@/features/editor';
import { Button } from '@/shared/ui';
import { NumberField } from './controls';
import { ParamField } from './property';

/** Свойства выбранного перехода. */
export function TransitionPanel({ transition: c, readOnly }: { transition: Transition; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const def = transitionDef(c.type);
  const id = { transitionId: c.id };
  const align = alignOf(c, sequence);
  const seconds = (v: number) => ({ ...id, duration: Math.round(v * 240_000) });
  const row = 'grid grid-cols-[8.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm';
  const images = Object.values(doc.mediaRefs).filter((r) => r.kind === 'image' && !r.matteOf);
  return (
    <div className="grid content-start gap-2 overflow-y-auto p-3">
      <label className={row}><span className="text-muted">{t('transition')}</span>
        <select aria-label={t('transition')} value={c.type} disabled={readOnly} onChange={(e) => s.run(updateTransition, { ...id, type: e.target.value })} className="h-7 rounded bg-raised px-1">
          {!def && <option value={c.type}>{c.type}</option>}
          {(isSound(c.type) ? SOUND_TRANSITIONS : VIDEO_TRANSITIONS).map((x) => <option key={x} value={x}>{t(`transitions.${x}`)}</option>)}
        </select>
      </label>
      <div className={row}><span className="text-muted">{t('length')}</span>
        <NumberField label={t('length')} value={c.duration / 240_000} min={s.step / 240_000} max={60} step={0.04} digits={2} unit={t('sec')} disabled={readOnly} onDrag={(v) => s.tweak(updateTransition, seconds(v))} onCommit={(v) => void s.settle(updateTransition, seconds(v))} onCancel={() => void s.settle(null)} />
      </div>
      {align && (
        <label className={row}><span className="text-muted">{t('align')}</span>
          <select aria-label={t('align')} value={align} disabled={readOnly} onChange={(e) => s.run(updateTransition, { ...id, align: e.target.value as typeof align })} className="h-7 rounded bg-raised px-1">
            {TRANSITION_ALIGNS.map((x) => <option key={x} value={x}>{t(`aligns.${x}`)}</option>)}
          </select>
        </label>
      )}
      {Object.entries(def?.params ?? {}).map(([k, p]) => {
        if (p.type === 'image' && c.params.pattern?.value !== 'image') return null;
        const value = c.params[k]?.value ?? p.value;
        const set = (v: unknown) => ({ ...id, name: k, value: v });
        return (
          <div key={k} className={row}><span className="truncate text-muted">{t(`params.${k}`)}</span>
            <div className="flex min-w-0 items-center gap-2">
              {p.type === 'image' ? (
                <select aria-label={t(`params.${k}`)} value={value as string} disabled={readOnly} onChange={(e) => s.run(setTransitionParam, set(e.target.value))} className="h-7 min-w-0 rounded bg-raised px-1">
                  <option value="">{t(images.length ? 'pickImage' : 'noImages')}</option>
                  {images.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              ) : <ParamField def={p} value={value} edit={{ label: t(`params.${k}`), disabled: readOnly, onDrag: (v) => s.tweak(setTransitionParam, set(v)), onCommit: (v) => void s.settle(setTransitionParam, set(v)), onCancel: () => void s.settle(null) }} />}
            </div>
          </div>
        );
      })}
      {!readOnly && (
        <div className="flex flex-wrap gap-2 pt-2">
          {def && <Button onClick={() => { savePrefs({ [isSound(c.type) ? 'sound' : 'video']: c.type as TransitionType, seconds: c.duration / 240_000 }); s.inform('defaultSaved'); }}>{t('makeDefault')}</Button>}
          <Button variant="quiet" onClick={() => s.run(removeTransitions, { transitionIds: [c.id] })}>{t('removeTransition')}</Button>
        </div>
      )}
    </div>
  );
}
