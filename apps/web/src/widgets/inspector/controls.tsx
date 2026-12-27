'use client';

import { EASING_KEYS, type Easing } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { curveTable } from '@editor/engine';

type Edit<T> = { value: T; onDrag: (v: T) => void; onCommit: (v: T) => void; onCancel: () => void; label: string; disabled?: boolean };

const BOX = 'h-7 rounded border border-line bg-bg px-1.5 tabular-nums disabled:opacity-50';

/** Число: тянется мышью вбок, щелчок открывает ввод, стрелки меняют на шаг. */
export function NumberField({ value, onDrag, onCommit, onCancel, label, min, max, step, unit = '', digits, disabled }: Edit<number> & { min: number; max: number; step: number; unit?: string; digits: number }) {
  const [typing, setTyping] = useState(false);
  const drag = useRef<{ x: number; from: number; now: number; moved: boolean } | null>(null);
  const fit = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const text = (v: number) => String(Number(v.toFixed(digits)));
  if (typing) {
    const done = (el: HTMLInputElement) => { const v = Number(el.value.replace(',', '.').replace(/[^\d.+-]/g, '')); setTyping(false); if (el.value.trim() !== '' && Number.isFinite(v)) onCommit(Math.min(max, Math.max(min, v))); };
    return <input autoFocus aria-label={label} defaultValue={text(value)} inputMode="decimal" onFocus={(e) => e.target.select()} onBlur={(e) => done(e.target)} className={`${BOX} w-20`} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setTyping(false); }} />;
  }
  return (
    <button
      type="button" role="spinbutton" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} disabled={disabled}
      className="h-7 min-w-14 whitespace-nowrap cursor-ew-resize touch-none rounded px-1.5 text-left text-accent tabular-nums hover:bg-raised disabled:text-muted"
      onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, from: value, now: value, moved: false }; } }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const by = e.clientX - d.x;
        if (!d.moved && Math.abs(by) < 3) return;
        d.moved = true;
        // Весь ход мыши на 400 точек, с Shift в десять раз быстрее, с Ctrl точнее.
        const span = Math.min(max - min, Math.max(Math.abs(d.from) * 4, step * 200));
        d.now = fit(d.from + (by / 400) * span * (e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1));
        onDrag(d.now);
      }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d?.moved) onCommit(d.now); else setTyping(true); }}
      onPointerCancel={() => { drag.current = null; onCancel(); }}
      onKeyDown={(e) => {
        const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
        if (by) { e.preventDefault(); e.stopPropagation(); onCommit(fit(value + by * step * (e.shiftKey ? 10 : 1))); }
        else if (e.key === 'Enter' || /^[\d-]$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); setTyping(true); }
      }}
    >
      {text(value)}{/^\p{L}/u.test(unit) ? ' ' : ''}{unit}
    </button>
  );
}

export function ColorField({ value, onDrag, onCommit, label, disabled }: Edit<string>) {
  const t = useTranslations('look');
  const last = useRef(value);
  const pick = async () => {
    const c = await pickColor();
    if (c) onCommit(c);
  };
  return (
    <span className="flex items-center gap-1">
      <input type="color" aria-label={label} value={value} disabled={disabled} onChange={(e) => { last.current = e.target.value; onDrag(e.target.value); }} onBlur={() => last.current !== value && onCommit(last.current)} ref={(el) => {
        // Окно цвета закрылось: браузер шлёт настоящее change, а React называет так каждый input.
        if (el) el.addEventListener('change', () => onCommit(el.value), { once: true });
      }} className="h-7 w-10 rounded border border-line bg-bg" />
      {'EyeDropper' in globalThis && (
        <button type="button" aria-label={t('eyedropper')} title={t('eyedropper')} disabled={disabled} onClick={() => void pick()} className="grid size-7 place-items-center rounded text-muted hover:bg-raised hover:text-text">
          <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden><path d="M13.700 2.300a2 2 0 0 0-2.800 0L9 4.200l-.9-.9-1 1 .9.900L3 10.200V13h2.800l5-5 .9.900 1-1-.9-.9 1.900-1.900a2 2 0 0 0 0-2.800zM5.200 11.500H4.500v-.7L9 6.300l.7.700z" /></svg>
        </button>
      )}
    </span>
  );
}

/** Ползунок рядом с числом. */
export function Slider({ value, onDrag, onCommit, label, min, max, step, disabled }: Omit<Edit<number>, 'onCancel'> & { min: number; max: number; step: number }) {
  return (
    <input
      type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} className="h-4 w-full min-w-16 accent-accent"
      onChange={(e) => onDrag(Number(e.target.value))} onPointerUp={(e) => onCommit(Number(e.currentTarget.value))} onKeyUp={(e) => /^(Arrow|Home|End|Page)/.test(e.key) && onCommit(Number(e.currentTarget.value))}
    />
  );
}

type Point = { x: number; y: number };
const STROKE = { all: 'stroke-text', red: 'stroke-[#ff6b5e]', green: 'stroke-[#5fd07a]', blue: 'stroke-[#6aa5ff]' } as const;

type Axis = 'hue' | 'luma' | 'sat';
const RAINBOW = 'linear-gradient(to right, #ff4d4d, #ffff4d, #4dff4d, #4dffff, #4d4dff, #ff4dff, #ff4d4d)';
const UNDER: Record<Axis, string> = { hue: RAINBOW, luma: 'linear-gradient(to right, #000, #fff)', sat: 'linear-gradient(to right, #808080, #ff3b3b)' };

/** Кривая до 16 точек (CC-12, CC-13). Щелчок ставит точку, двойной щелчок убирает. */
export function CurveField({ value, onDrag, onCommit, label, tone, axis, disabled }: Omit<Edit<Point[]>, 'onCancel'> & { tone: keyof typeof STROKE; axis?: Axis }) {
  const drag = useRef<{ i: number; now: Point[] } | null>(null);
  const S = 200;
  const H = axis ? 110 : S;
  const loop = axis === 'hue';
  const table = curveTable(value, loop);
  // Края круга тона это одна точка. Пока внутри есть свои точки, она ничего не решает.
  const idle = (p: Point) => loop && value.length > 2 && (p.x < 0.0001 || p.x > 0.9999);
  const at = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.closest('svg')!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)) };
  };
  const near = (q: Point, p: Point) => !idle(q) && Math.hypot(q.x - p.x, (q.y - p.y) * (H / S)) < 0.06;
  const place = (list: Point[], i: number, p: Point) => list.map((q, k) => {
    if (k === i) return { x: Math.min((list[i + 1]?.x ?? 1.01) - 0.01, Math.max((list[i - 1]?.x ?? -0.01) + 0.01, axis && (i === 0 || i === list.length - 1) ? q.x : p.x)), y: p.y };
    return loop && list.length === 2 ? { ...q, y: p.y } : q;
  });
  return (
    <svg
      viewBox={`0 0 ${S} ${H}`} role="img" aria-label={label} className={`w-full max-w-72 touch-none rounded border border-line bg-bg ${disabled ? 'pointer-events-none opacity-50' : ''}`}
      style={axis ? { backgroundImage: `linear-gradient(rgb(0 0 0 / .72), rgb(0 0 0 / .72)), ${UNDER[axis]}` } : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const p = at(e);
        let i = value.findIndex((q) => near(q, p));
        let now = value;
        if (i < 0) {
          if (value.length >= 16 || value.some((q) => Math.abs(q.x - p.x) < 0.015)) return;
          // В кривых HSL точка встаёт на линию: щелчок сам по себе цвет не меняет.
          const q = axis ? { x: p.x, y: table[Math.round(p.x * 255)]! } : p;
          now = [...value, q].sort((a, b) => a.x - b.x);
          i = now.indexOf(q);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { i, now };
        if (now !== value) onDrag(now);
      }}
      onPointerMove={(e) => { const d = drag.current; if (d) onDrag((d.now = place(d.now, d.i, at(e)))); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d && d.now !== value) onCommit(d.now); }}
      onDoubleClick={(e) => { const p = at(e); const i = value.findIndex((q) => near(q, p)); if (i > 0 && i < value.length - 1) onCommit(value.filter((_, k) => k !== i)); }}
    >
      {[1, 2, 3].map((n) => <path key={n} d={`M${(n * S) / 4} 0V${H}M0 ${(n * H) / 4}H${S}`} className="stroke-line/60" />)}
      <path d={axis ? `M0 ${H / 2}H${S}` : `M0 ${S}L${S} 0`} className="stroke-line" />
      <polyline points={Array.from(table, (y, i) => `${(i / 255) * S},${(1 - y) * H}`).join(' ')} className={`fill-none stroke-2 ${STROKE[tone]}`} />
      {value.map((p, i) => (idle(p) ? null : <circle key={i} cx={p.x * S} cy={(1 - p.y) * H} r={axis ? 4 : 5} className={`fill-bg stroke-2 ${STROKE[tone]}`} />))}
    </svg>
  );
}

/** Цветовое колесо (CC-14). Тянется мышью, с Shift точнее, двойной щелчок возвращает в середину. */
export function WheelField({ value, onDrag, onCommit, onCancel, label, disabled }: Edit<Point>) {
  const drag = useRef<{ x: number; y: number; from: Point; now: Point | null } | null>(null);
  const inside = (p: Point): Point => { const [x, y] = [p.x - 0.5, p.y - 0.5]; const k = Math.max(1, Math.hypot(x, y) * 2); return { x: 0.5 + x / k, y: 0.5 + y / k }; };
  return (
    <div
      role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuenow={Math.round(Math.hypot(value.x - 0.5, value.y - 0.5) * 200)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${Math.round((value.x - 0.5) * 200)}, ${Math.round((0.5 - value.y) * 200)}`}
      className={`relative aspect-square w-full max-w-28 touch-none rounded-full border border-line ${disabled ? 'opacity-50' : 'cursor-crosshair'}`}
      style={{ backgroundImage: 'radial-gradient(closest-side, #2b2b2b 25%, rgb(43 43 43 / .55) 70%, rgb(43 43 43 / 0) 100%), conic-gradient(from 90deg, #e5484d, #c44fc4, #5b6ee1, #3fb8c9, #46a758, #d5b83c, #e5484d)' }}
      onPointerDown={(e) => { if (disabled || e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: value, now: null }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const k = (e.shiftKey ? 0.2 : 0.6) / e.currentTarget.clientWidth;
        onDrag((d.now = inside({ x: d.from.x + (e.clientX - d.x) * k, y: d.from.y + (e.clientY - d.y) * k })));
      }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d?.now) onCommit(d.now); }}
      onPointerCancel={() => { drag.current = null; onCancel(); }}
      onDoubleClick={() => !disabled && onCommit({ x: 0.5, y: 0.5 })}
      onKeyDown={(e) => {
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!by || disabled) return;
        e.preventDefault();
        e.stopPropagation();
        onCommit(inside({ x: value.x + by[0]! * 0.01, y: value.y + by[1]! * 0.01 }));
      }}
    >
      <span className="pointer-events-none absolute inset-0 m-auto size-1 rounded-full bg-muted" />
      <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-text bg-bg" style={{ left: `${value.x * 100}%`, top: `${value.y * 100}%` }} />
    </div>
  );
}

/** Взять цвет с экрана. null: передумали. */
export async function pickColor(): Promise<string | null> {
  try {
    return (await new (window as unknown as { EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper().open()).sRGBHex.toLowerCase();
  } catch {
    return null;
  }
}
export const canPick = () => 'EyeDropper' in globalThis;

export function EasingSelect({ value, onChange }: { value: Easing | null; onChange: (e: Easing) => void }) {
  const t = useTranslations('look');
  return (
    <select aria-label={t('easing')} value={value ?? ''} onChange={(e) => onChange(e.target.value as Easing)} className="h-7 rounded bg-raised px-1">
      {value === null && <option value="">{t('easings.mixed')}</option>}
      {EASING_KEYS.map((k) => <option key={k} value={k}>{t(`easings.${k}`)}</option>)}
    </select>
  );
}
