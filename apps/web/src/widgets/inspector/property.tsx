'use client';

import { valueAt, type Animatable, type Item, type Key, type ParamDef, type Tick } from '@editor/schema';
import { propertyOf, setProperty, moveKeys, editKeys } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useEditor } from '@/features/editor';
import { ColorField, CurveField, NumberField, Slider, WheelField } from './controls';

/** Выбранные ключи: путь значения и время. Общие для всей панели. */
export type KeyPick = ReadonlyMap<string, ReadonlySet<Tick>>;
export type Keys = { pick: KeyPick; setPick: (p: KeyPick) => void };
type KeyEdit = { path: string[]; keys: Key[]; value?: unknown };
/** Общий масштаб хранится в двух осях: правка ключей одной повторяется на другой. */
export function paired(item: Item, edits: KeyEdit[]): { itemId: string; edits: KeyEdit[] } {
  const x = edits.find((e) => e.path.join() === 'motion,scaleX');
  const same = JSON.stringify(item.motion.scaleX) === JSON.stringify(item.motion.scaleY);
  return { itemId: item.id, edits: x && same && !edits.some((e) => e.path.join() === 'motion,scaleY') ? [...edits, { ...x, path: ['motion', 'scaleY'] }] : edits };
}
export const pathKey = (p: readonly string[]) => p.join('/');

/** Время плейхеда внутри клипа. Обновляет панель не чаще кадра и только если время сменилось. */
export function useLocalTime(item: Item): Tick {
  const s = useEditor();
  const read = () => Math.min(item.duration - s.step, Math.max(0, s.frame - item.start));
  const [t, setT] = useState(read);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    let raf = 0;
    const tick = () => { raf = requestAnimationFrame(tick); setT(latest.current()); };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return t;
}

/** Одна строка: секундомер, название, поля, ключи. */
export function Property({ item, path, label, t: now, keys, readOnly, children, animate = true }: {
  item: Item; path: string[]; label: string; t: Tick; keys: Keys; readOnly: boolean; animate?: boolean; children: (value: unknown, edit: { onDrag: (v: unknown) => void; onCommit: (v: unknown) => void; onCancel: () => void; disabled: boolean; label: string }) => ReactNode;
}) {
  const t = useTranslations('look');
  const s = useEditor();
  const a = propertyOf(item, path);
  if (!a) return null;
  const value = valueAt(a, now);
  const args = (v: unknown) => ({ ids: [item.id], path, value: v, at: item.start + now });
  const animated = !!a.keys?.length;
  const toggle = () => s.run(editKeys, paired(item, [{ path, keys: animated ? [] : [{ t: now, v: value, interp: 'linear' }], value }]));
  const here = a.keys?.some((k) => k.t === now);
  return (
    <div className="grid grid-cols-[1.25rem_7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm">
      {animate ? (
        <button type="button" disabled={readOnly} aria-pressed={animated} aria-label={t(animated ? 'keysOff' : 'keysOn', { name: label })} title={t(animated ? 'keysOff' : 'keysOn', { name: label })} onClick={toggle} className="grid size-5 place-items-center rounded text-muted hover:text-text aria-pressed:text-accent">
          <svg viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-[1.400]" aria-hidden><circle cx="8" cy="9" r="5" /><path d="M8 9V6M6.500 2h3" /></svg>
        </button>
      ) : <span />}
      <span className="truncate text-muted" title={label}>{label}</span>
      <div className="flex min-w-0 items-center gap-2">
        {children(value, { label, disabled: readOnly, onDrag: (v) => s.tweak(setProperty, args(v)), onCommit: (v) => void s.settle(setProperty, args(v)), onCancel: () => void s.settle(null) })}
      </div>
      {animated && (
        <div className="col-span-3 flex items-center gap-1 pb-1 pl-7">
          <KeyNav a={a} item={item} now={now} here={!!here} readOnly={readOnly} onToggle={() => s.run(editKeys, paired(item, [{ path, keys: here ? a.keys!.filter((k) => k.t !== now) : [...a.keys!, { t: now, v: value, interp: a.keys!.findLast((k) => k.t < now)?.interp ?? 'linear' }] }]))} />
          <Lane item={item} path={path} a={a} now={now} keys={keys} readOnly={readOnly} label={label} />
        </div>
      )}
    </div>
  );
}

function KeyNav({ a, item, now, here, readOnly, onToggle }: { a: Animatable; item: Item; now: Tick; here: boolean; readOnly: boolean; onToggle: () => void }) {
  const t = useTranslations('look');
  const s = useEditor();
  const prev = a.keys!.findLast((k) => k.t < now);
  const next = a.keys!.find((k) => k.t > now);
  const go = (k: Key | undefined) => k && s.seek(item.start + k.t);
  const cls = 'grid h-5 w-4 place-items-center rounded text-muted hover:text-text disabled:opacity-30';
  return (
    <span className="flex shrink-0">
      <button type="button" aria-label={t('prevKey')} disabled={!prev} onClick={() => go(prev)} className={cls}><svg viewBox="0 0 8 10" className="h-2.5 fill-current" aria-hidden><path d="M7 1v8L1 5z" /></svg></button>
      <button type="button" aria-label={t(here ? 'dropKey' : 'putKey')} title={t(here ? 'dropKey' : 'putKey')} aria-pressed={here} disabled={readOnly} onClick={onToggle} className={`${cls} aria-pressed:text-accent`}><svg viewBox="0 0 10 10" className="h-3 fill-current" aria-hidden><path d="M5 0l5 5-5 5-5-5z" /></svg></button>
      <button type="button" aria-label={t('nextKey')} disabled={!next} onClick={() => go(next)} className={cls}><svg viewBox="0 0 8 10" className="h-2.5 fill-current" aria-hidden><path d="M1 1v8l6-4z" /></svg></button>
    </span>
  );
}

/** Ключи на отрезке клипа. Тянутся мышью, Shift добавляет к выбору. */
function Lane({ item, path, a, now, keys: { pick, setPick }, readOnly, label }: { item: Item; path: string[]; a: Animatable; now: Tick; keys: Keys; readOnly: boolean; label: string }) {
  const s = useEditor();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; by: Tick; pick: KeyPick } | null>(null);
  const id = pathKey(path);
  const mine = pick.get(id);
  const edits = (p: KeyPick, by: Tick) => paired(s.sequence.items[item.id]!, [...p].flatMap(([k, times]) => { const at = k.split('/'); const v = propertyOf(s.sequence.items[item.id]!, at); return v?.keys ? [{ path: at, keys: moveKeys(v.keys, times, by) }] : []; }));
  return (
    <div
      ref={box} aria-label={label} className="relative h-5 min-w-0 flex-1 rounded bg-bg"
      onPointerDown={(e) => { if (e.target === e.currentTarget) { setPick(new Map()); const r = e.currentTarget.getBoundingClientRect(); s.seek(item.start + ((e.clientX - r.left) / r.width) * item.duration); } }}
    >
      <span className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: `${(now / item.duration) * 100}%` }} />
      {a.keys!.map((k, i) => (
        // Ключ React по номеру: время меняется прямо во время перетаскивания, а кнопка должна остаться той же.
        <button
          key={i} type="button" aria-label={`${label} ${Math.round(k.t / s.step)}`} aria-pressed={mine?.has(k.t) ?? false} disabled={readOnly}
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 touch-none text-muted aria-pressed:text-accent" style={{ left: `${(k.t / item.duration) * 100}%` }}
          onPointerDown={(e) => {
            const was = mine?.has(k.t);
            const next = new Map(e.shiftKey || was ? pick : []);
            const set = new Set(next.get(id));
            if (e.shiftKey && was) set.delete(k.t);
            else set.add(k.t);
            next.set(id, set);
            setPick(next);
            if (e.shiftKey) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, by: 0, pick: next };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const by = Math.round(((e.clientX - d.x) / box.current!.clientWidth) * item.duration / s.step) * s.step;
            if (by === d.by) return;
            d.by = by;
            s.tweak(editKeys, edits(d.pick, by));
          }}
          onPointerCancel={() => { drag.current = null; s.settle(null); }}
          onPointerUp={() => {
            const d = drag.current;
            drag.current = null;
            if (!d?.by) return void s.settle(null);
            if (s.settle(editKeys, edits(d.pick, d.by))) setPick(new Map([...d.pick].map(([k2, set]) => [k2, new Set([...set].map((x) => x + d.by))])));
          }}
        >
          <svg viewBox="0 0 10 10" className="size-3 fill-current" aria-hidden><path d={k.interp === 'hold' ? 'M1 1h8v8H1z' : k.interp === 'bezier' ? 'M5 0a5 5 0 1 0 0 10A5 5 0 0 0 5 0z' : 'M5 0l5 5-5 5-5-5z'} /></svg>
        </button>
      ))}
    </div>
  );
}

/** Поле под тип параметра эффекта. */
export function ParamField({ def, value, edit, tone, lut }: { def: ParamDef; value: unknown; edit: { onDrag: (v: unknown) => void; onCommit: (v: unknown) => void; onCancel: () => void; disabled: boolean; label: string }; tone?: string; lut?: ReactNode }) {
  const t = useTranslations('look');
  switch (def.type) {
    case 'number': {
      const step = def.step ?? 1;
      const digits = Math.max(0, -Math.floor(Math.log10(step)));
      return <><NumberField {...edit} value={value as number} min={def.min} max={def.max} step={step} digits={digits} unit={def.unit && /\p{L}/u.test(def.unit) ? t(`units.${def.unit}`) : (def.unit ?? '')} /><Slider {...edit} value={value as number} min={def.min} max={def.max} step={step} /></>;
    }
    case 'color': return <ColorField {...edit} value={value as string} />;
    case 'point': {
      if (def.wheel) return <WheelField {...edit} value={value as { x: number; y: number }} />;
      const p = value as { x: number; y: number };
      return <>{(['x', 'y'] as const).map((k) => <NumberField key={k} label={`${edit.label} ${k.toUpperCase()}`} disabled={edit.disabled} value={p[k] * 100} min={-200} max={300} step={0.1} digits={1} unit="%" onDrag={(v) => edit.onDrag({ ...p, [k]: v / 100 })} onCommit={(v) => edit.onCommit({ ...p, [k]: v / 100 })} onCancel={edit.onCancel} />)}</>;
    }
    case 'bool': return <input type="checkbox" aria-label={edit.label} checked={value as boolean} disabled={edit.disabled} onChange={(e) => edit.onCommit(e.target.checked)} className="size-4 accent-accent" />;
    case 'choice': return <select aria-label={edit.label} value={value as string} disabled={edit.disabled} onChange={(e) => edit.onCommit(e.target.value)} className="h-7 rounded bg-raised px-1">{def.options.map((o) => <option key={o} value={o}>{t(`choices.${o}`)}</option>)}</select>;
    case 'curve': return <CurveField {...edit} value={value as { x: number; y: number }[]} tone={(def.axis ? 'all' : tone ?? 'all') as 'all'} {...(def.axis ? { axis: def.axis } : {})} />;
    case 'sound':
    case 'lut': return <>{lut}</>;
  }
}
