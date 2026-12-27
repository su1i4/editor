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
      className="h-7 min-w-14 cursor-ew-resize touch-none rounded px-1.5 text-left text-accent tabular-nums hover:bg-raised disabled:text-muted"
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
    try {
      const { sRGBHex } = await new (window as unknown as { EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper().open();
      onCommit(sRGBHex.toLowerCase());
    } catch {
      // передумали
    }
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

/** Кривая до 16 точек (CC-12). Щелчок ставит точку, двойной щелчок убирает. */
export function CurveField({ value, onDrag, onCommit, label, tone, disabled }: Omit<Edit<Point[]>, 'onCancel'> & { tone: keyof typeof STROKE }) {
  const drag = useRef<{ i: number; now: Point[] } | null>(null);
  const S = 200;
  const table = curveTable(value);
  const at = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.closest('svg')!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)) };
  };
  const place = (list: Point[], i: number, p: Point) => list.map((q, k) => (k !== i ? q : { x: Math.min((list[i + 1]?.x ?? 1.01) - 0.01, Math.max((list[i - 1]?.x ?? -0.01) + 0.01, p.x)), y: p.y }));
  return (
    <svg
      viewBox={`0 0 ${S} ${S}`} role="img" aria-label={label} className={`aspect-square w-full max-w-56 touch-none rounded border border-line bg-bg ${disabled ? 'pointer-events-none opacity-50' : ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const p = at(e);
        let i = value.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.06);
        let now = value;
        if (i < 0) {
          if (value.length >= 16 || value.some((q) => Math.abs(q.x - p.x) < 0.015)) return;
          now = [...value, p].sort((a, b) => a.x - b.x);
          i = now.indexOf(p);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { i, now };
        if (now !== value) onDrag(now);
      }}
      onPointerMove={(e) => { const d = drag.current; if (d) onDrag((d.now = place(d.now, d.i, at(e)))); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d && d.now !== value) onCommit(d.now); }}
      onDoubleClick={(e) => { const p = at(e); const i = value.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.06); if (i > 0 && i < value.length - 1) onCommit(value.filter((_, k) => k !== i)); }}
    >
      {[1, 2, 3].map((n) => <path key={n} d={`M${(n * S) / 4} 0V${S}M0 ${(n * S) / 4}H${S}`} className="stroke-line/60" />)}
      <path d={`M0 ${S}L${S} 0`} className="stroke-line" />
      <polyline points={Array.from(table, (y, i) => `${(i / 255) * S},${(1 - y) * S}`).join(' ')} className={`fill-none stroke-2 ${STROKE[tone]}`} />
      {value.map((p, i) => <circle key={i} cx={p.x * S} cy={(1 - p.y) * S} r={5} className={`fill-bg stroke-2 ${STROKE[tone]}`} />)}
    </svg>
  );
}

export function EasingSelect({ value, onChange }: { value: Easing | null; onChange: (e: Easing) => void }) {
  const t = useTranslations('look');
  return (
    <select aria-label={t('easing')} value={value ?? ''} onChange={(e) => onChange(e.target.value as Easing)} className="h-7 rounded bg-raised px-1">
      {value === null && <option value="">{t('easings.mixed')}</option>}
      {EASING_KEYS.map((k) => <option key={k} value={k}>{t(`easings.${k}`)}</option>)}
    </select>
  );
}
