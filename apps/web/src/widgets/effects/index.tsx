'use client';

import { isSoundEffect, SOUND_EFFECT_TYPES, SOUND_EFFECTS, SOUND_GROUPS, SOUND_PRESET_KEYS, EFFECT_GROUPS, EFFECT_TYPES, EFFECTS, SOUND_TRANSITIONS, TRANSITION_GROUPS, TRANSITION_TYPES, TRANSITIONS, VIDEO_TRANSITIONS, type TransitionType, type EffectGroup, type EffectPreset, type EffectType } from '@editor/schema';
import { addEffect, pasteEffects, soundPreset } from '@editor/timeline';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useLoads } from './loads';
import { lookKeys, removeEffectPreset, useEffectPresets } from '@/entities/look';
import { DRAG_EFFECT, DRAG_TRANSITION, savePrefs, transitionPrefs, useEditor, useEditorState, useSequence } from '@/features/editor';
import { loadOf } from '@editor/engine';
import { useErrorText } from '@/shared/api/use-error-text';
import { FormError } from '@/shared/ui';

type Tab = EffectGroup | 'sound' | 'all' | 'favorite' | 'recent' | 'presets' | 'transitions';
const STORE = 'effects';
const read = (): { favorite: EffectType[]; recent: EffectType[] } => {
  try {
    const x = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is EffectType => EFFECT_TYPES.includes(t)) : []);
    return { favorite: list(x.favorite), recent: list(x.recent) };
  } catch {
    return { favorite: [], recent: [] };
  }
};

/** Каталог эффектов: поиск, избранное, недавние, свои наборы. Наведение показывает эффект на кадре (FX-02). */
export function Effects({ workspaceId, readOnly }: { workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('look');
  const errorText = useErrorText();
  const s = useEditor();
  const queries = useQueryClient();
  const { sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const presets = useEffectPresets(workspaceId);
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [mine, setMine] = useState(read);
  const [error, setError] = useState<string | null>(null);
  const loads = useLoads();
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const ids = [...selection].filter((i) => sequence.tracks[sequence.items[i]?.trackId ?? '']?.kind === 'video');
  const can = !readOnly && ids.length > 0;
  const heard = [...selection].filter((i) => sequence.items[i]?.audio);
  const applySound = (show: () => boolean) => { if (readOnly || !heard.length) return s.inform('chooseSound'); if (show()) s.setSide('props'); };
  const keep = (next: typeof mine) => {
    setMine(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      // без хранилища избранное живёт до закрытия вкладки
    }
  };
  const leave = () => {
    clearTimeout(hover.current);
    if (s.state.draft) s.settle(null);
  };
  useEffect(() => () => clearTimeout(hover.current), []);
  const enter = (show: () => void) => {
    clearTimeout(hover.current);
    if (can && !s.state.playing.program) hover.current = setTimeout(show, 180);
  };
  const apply = (type: EffectType) => {
    clearTimeout(hover.current);
    const alone = !can && !readOnly && EFFECTS[type].group === 'generate';
    if (!can && !alone) return s.inform('chooseClip');
    keep({ ...mine, recent: [type, ...mine.recent.filter((x) => x !== type)].slice(0, 12) });
    if (alone) return s.generate(type);
    s.applyEffect(type, ids);
  };
  const applyPreset = (p: EffectPreset) => {
    clearTimeout(hover.current);
    if (p.effects.every((x) => isSoundEffect(x.type))) return applySound(() => s.settle(pasteEffects, { ids: heard, effects: p.effects }));
    if (!can) return s.inform('chooseClip');
    if (s.settle(pasteEffects, { ids, effects: p.effects, masks: p.masks })) s.setSide('props');
  };

  const query = search.trim().toLowerCase();
  const list = EFFECT_TYPES.filter((e) => (query ? t(`effects.${e}`).toLowerCase().includes(query) || e.toLowerCase().includes(query) : tab === 'all' || tab === EFFECTS[e].group || (tab === 'favorite' && mine.favorite.includes(e)) || (tab === 'recent' && mine.recent.includes(e))));
  if (tab === 'recent' && !query) list.sort((a, b) => mine.recent.indexOf(a) - mine.recent.indexOf(b));
  const tabs: Tab[] = ['transitions', 'sound', 'all', 'favorite', 'recent', 'presets', ...EFFECT_GROUPS];
  const crossings = TRANSITION_TYPES.filter((x) => (query ? t(`transitions.${x}`).toLowerCase().includes(query) : tab === 'transitions'));
  const sounds = SOUND_EFFECT_TYPES.filter((x) => (query ? t(`effects.${x}`).toLowerCase().includes(query) : tab === 'sound'));
  const styles = SOUND_PRESET_KEYS.filter((x) => (query ? t(`soundPresets.${x}`).toLowerCase().includes(query) : tab === 'sound'));
  const showPresets = tab === 'presets' && !query;
  const card = 'min-w-0 flex-1 truncate px-2.5 py-1.5 text-left';

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-3">
      <input type="search" aria-label={t('findEffect')} placeholder={t('findEffect')} value={search} onChange={(e) => setSearch(e.target.value)} className="min-h-9 rounded-md border border-line bg-bg px-3" />
      <div className="flex flex-wrap gap-0.5 text-sm">
        {tabs.map((x) => <button key={x} type="button" aria-pressed={x === tab && !query} onClick={() => { setTab(x); setSearch(''); }} className="rounded px-2 py-1 text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text">{t(`groups.${x}`)}</button>)}
      </div>
      <FormError>{error}</FormError>
      {tab === 'transitions' && !query && <Defaults />}
      <p className="text-xs text-muted">{t(tab === 'transitions' && !query ? 'transitionHint' : tab === 'sound' && !query ? 'soundHint' : can ? 'effectHint' : 'effectNeedsClip')}</p>
      <ul className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-1 overflow-y-auto" onPointerLeave={leave}>
        {TRANSITION_GROUPS.map((group) => {
          const own = crossings.filter((x) => TRANSITIONS[x].group === group);
          return own.length > 0 && [
            <li key={group} className="col-span-full pt-1 text-xs text-muted">{t(`crossGroups.${group}`)}</li>,
            ...own.map((x) => (
              <li key={x} className="flex rounded border-l-2 border-[#b79be0] bg-raised text-sm hover:bg-raised-hover" draggable={!readOnly} onDragStart={(e) => e.dataTransfer.setData(DRAG_TRANSITION, x)}>
                <button type="button" className={card} title={t(`transitions.${x}`)} disabled={readOnly} onDoubleClick={() => s.applyTransition(x)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); s.applyTransition(x); } }}>{t(`transitions.${x}`)}</button>
              </li>
            )),
          ];
        })}
        {styles.length > 0 && <li className="col-span-full pt-1 text-xs text-muted">{t('soundStyles')}</li>}
        {styles.map((x) => <li key={x} className="flex rounded border-l-2 border-[#8fc4ad] bg-raised text-sm hover:bg-raised-hover"><button type="button" className={card} title={t(`soundPresets.${x}`)} disabled={readOnly} onDoubleClick={() => applySound(() => s.settle(pasteEffects, { ids: heard, effects: soundPreset(x) }))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applySound(() => s.settle(pasteEffects, { ids: heard, effects: soundPreset(x) })); } }}>{t(`soundPresets.${x}`)}</button></li>)}
        {SOUND_GROUPS.map((group) => {
          const own = sounds.filter((x) => SOUND_EFFECTS[x].group === group);
          return own.length > 0 && [
            <li key={group} className="col-span-full pt-1 text-xs text-muted">{t(`soundGroups.${group}`)}</li>,
            ...own.map((x) => (
              <li key={x} className="flex rounded border-l-2 border-[#8fc4ad] bg-raised text-sm hover:bg-raised-hover" draggable={!readOnly} onDragStart={(e) => e.dataTransfer.setData(DRAG_EFFECT, x)}>
                <button type="button" className={card} title={t(`effects.${x}`)} disabled={readOnly} onDoubleClick={() => applySound(() => s.settle(addEffect, { ids: heard, type: x }))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applySound(() => s.settle(addEffect, { ids: heard, type: x })); } }}>{t(`effects.${x}`)}</button>
              </li>
            )),
          ];
        })}
        {!showPresets && tab !== 'transitions' && tab !== 'sound' && list.map((e) => (
          <li key={e} className="flex rounded bg-raised text-sm hover:bg-raised-hover" draggable={!readOnly} onDragStart={(x) => { leave(); x.dataTransfer.setData(DRAG_EFFECT, e); }} onPointerEnter={() => enter(() => s.tweak(addEffect, { ids, type: e }))} onPointerLeave={leave}>
            <button type="button" className={card} title={t(`effects.${e}`)} onDoubleClick={() => apply(e)} onKeyDown={(x) => { if (x.key === 'Enter') { x.preventDefault(); apply(e); } }}>{t(`effects.${e}`)}</button>
            {loads?.[e] !== undefined && <span role="img" aria-label={t(`loads.${loadOf(loads[e]!)}`)} title={t('loadTitle', { level: t(`loads.${loadOf(loads[e]!)}`), ms: loads[e]!.toFixed(1) })} data-load={loadOf(loads[e]!)} className={`size-1.5 shrink-0 self-center rounded-full ${{ light: 'bg-[#7fb77e]', medium: 'bg-accent', heavy: 'bg-bad' }[loadOf(loads[e]!)]}`} />}
            <button type="button" aria-label={t('favorite', { name: t(`effects.${e}`) })} aria-pressed={mine.favorite.includes(e)} onClick={() => keep({ ...mine, favorite: mine.favorite.includes(e) ? mine.favorite.filter((x) => x !== e) : [...mine.favorite, e] })} className="px-1.5 text-muted hover:text-text aria-pressed:text-accent">
              <svg viewBox="0 0 16 16" className={`size-3.5 stroke-current ${mine.favorite.includes(e) ? 'fill-current' : 'fill-none'}`} aria-hidden><path d="M8 2l1.800 3.800 4.200.6-3 2.900.7 4.200L8 11.500 4.300 13.500l.7-4.200-3-2.900 4.200-.6z" /></svg>
            </button>
          </li>
        ))}
        {showPresets && presets.data?.map((p) => (
          <li key={p.id} className="flex rounded bg-raised text-sm hover:bg-raised-hover" onPointerEnter={() => enter(() => s.tweak(pasteEffects, { ids, effects: p.effects, masks: p.masks }))} onPointerLeave={leave}>
            <button type="button" className={card} title={p.name} onDoubleClick={() => applyPreset(p)} onKeyDown={(x) => { if (x.key === 'Enter') { x.preventDefault(); applyPreset(p); } }}>{p.name}{p.shared ? ` (${t('team')})` : ''}</button>
            {!readOnly && <button type="button" aria-label={t('removePreset', { name: p.name })} title={t('removePreset', { name: p.name })} onClick={() => void removeEffectPreset(workspaceId, p.id).then(() => queries.invalidateQueries({ queryKey: lookKeys.presets(workspaceId) }), (e) => setError(errorText(e)))} className="px-2 text-muted hover:text-bad">×</button>}
          </li>
        ))}
        {((showPresets && !presets.data?.length) || (!showPresets && !list.length && !crossings.length && !sounds.length && !styles.length)) && <li className="col-span-full py-8 text-center text-sm text-muted">{t(showPresets ? 'noPresets' : tab === 'favorite' && !query ? 'noFavorite' : tab === 'recent' && !query ? 'noRecent' : 'notFound')}</li>}
      </ul>
    </div>
  );
}

/** Что ставит клавиша и что делать, когда материала за краем нет. */
function Defaults() {
  const t = useTranslations('look');
  const [p, setP] = useState(transitionPrefs);
  const save = (patch: Partial<typeof p>) => { savePrefs(patch); setP(transitionPrefs()); };
  const select = 'h-7 min-w-0 rounded bg-raised px-1';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
      <label className="flex items-center gap-1.5">{t('defaultVideo')}<select value={p.video} onChange={(e) => save({ video: e.target.value as TransitionType })} className={select}>{VIDEO_TRANSITIONS.map((x) => <option key={x} value={x}>{t(`transitions.${x}`)}</option>)}</select></label>
      <label className="flex items-center gap-1.5">{t('defaultSound')}<select value={p.sound} onChange={(e) => save({ sound: e.target.value as TransitionType })} className={select}>{SOUND_TRANSITIONS.map((x) => <option key={x} value={x}>{t(`transitions.${x}`)}</option>)}</select></label>
      <label className="flex items-center gap-1.5">{t('defaultLength')}<input type="number" min={0.1} max={30} step={0.1} defaultValue={p.seconds} onChange={(e) => { const v = Number(e.target.value); if (v >= 0.05 && v <= 30) save({ seconds: v }); }} className={`${select} w-16`} /></label>
      <label className="flex items-center gap-1.5">{t('defaultMissing')}<select value={p.missing} onChange={(e) => save({ missing: e.target.value as typeof p.missing })} className={select}>{(['ask', 'repeat', 'trim'] as const).map((x) => <option key={x} value={x}>{t(`missing.${x}`)}</option>)}</select></label>
    </div>
  );
}
