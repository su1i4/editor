'use client';

import { biquad, responseDb, type FilterKind } from '@editor/engine';
import { EQ_BANDS, SOUND_EFFECTS, valueAt, type Animatable, type Effect, type Item, type Tick } from '@editor/schema';
import { setMany } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { useEditor } from '@/features/editor';

const [W, H, TOP] = [360, 150, 24];
const toX = (f: number) => (Math.log10(f / 20) / 3) * W;
const toF = (x: number) => 20 * 10 ** ((Math.min(W, Math.max(0, x)) / W) * 3);
const toY = (db: number) => H / 2 - (Math.min(TOP, Math.max(-TOP, db)) / TOP) * (H / 2 - 6);
const FREQS = Array.from({ length: 121 }, (_, i) => toF((i / 120) * W));
const FLAT = ['highpass', 'lowpass', 'notch'];

/** Эквалайзер на 8 полос с живым спектром клипа. Точка тянется, колесо меняет ширину полосы, двойной щелчок обнуляет. */
export function EqGraph({ item, effect, t: now, band, onBand, readOnly }: { item: Item; effect: Effect; t: Tick; band: number; onBand: (n: number) => void; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const svg = useRef<SVGSVGElement>(null);
  const spectrum = useRef<SVGPathElement>(null);
  const drag = useRef<{ n: number; last: { path: string[]; value: unknown }[] | null } | null>(null);
  const read = (k: string) => { const a = effect.params[k]; return (a ? valueAt(a as Animatable, now) : SOUND_EFFECTS.eq.params[k]!.value) as number | string; };
  const bands = Array.from({ length: EQ_BANDS }, (_, i) => ({ n: i + 1, type: read(`b${i + 1}type`) as string, freq: read(`b${i + 1}freq`) as number, gain: read(`b${i + 1}gain`) as number, q: read(`b${i + 1}q`) as number }));

  useEffect(() => {
    let raf = 0;
    const mixer = () => s.program?.mixer;
    mixer()?.listen(item.id);
    const data = new Float32Array(2048);
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const el = spectrum.current;
      if (!el) return;
      if (!mixer()?.spectrum(data)) { if (el.getAttribute('d')) el.setAttribute('d', ''); return; }
      let d = `M0 ${H}`;
      for (let x = 0; x <= W; x += 3) {
        const [a, b] = [toF(x), toF(x + 3)].map((f) => Math.min(2047, Math.max(1, Math.round((f / 24_000) * 2048)))) as [number, number];
        let m = -140;
        for (let k = a; k <= Math.max(a, b - 1); k++) m = Math.max(m, data[k]!);
        d += `L${x} ${(H - Math.min(1, Math.max(0, (m + 100) / 90)) * H).toFixed(1)}`;
      }
      el.setAttribute('d', `${d}L${W} ${H}Z`);
    };
    paint();
    return () => { cancelAnimationFrame(raf); mixer()?.listen(null); };
  }, [s, item.id]);

  const on = bands.filter((b) => b.type !== 'off');
  const curve = FREQS.map((f, i) => `${i ? 'L' : 'M'}${toX(f).toFixed(1)} ${toY(on.reduce((sum, b) => sum + responseDb(biquad(b.type as FilterKind, b.freq, b.q, b.gain), f), 0)).toFixed(1)}`).join('');
  const point = (e: React.PointerEvent) => { const r = svg.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  const set = (n: number, values: Record<string, unknown>, done: boolean) => {
    const args = { ids: [item.id], at: item.start + now, values: Object.entries(values).map(([k, value]) => ({ path: ['effects', effect.id, 'params', `b${n}${k}`], value })) };
    if (done) s.settle(setMany, args); else s.tweak(setMany, args);
    return args.values;
  };
  return (
    <div className="grid gap-1.5">
      <svg
        ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('eqGraph')} className="w-full touch-none rounded border border-line bg-bg"
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const p = point(e);
          const b = bands[d.n - 1]!;
          d.last = set(d.n, { freq: Math.round(toF(p.x)), ...(FLAT.includes(b.type) ? {} : { gain: Math.round((((H / 2 - p.y) / (H / 2 - 6)) * TOP) * 10) / 10 }) }, false);
        }}
        onPointerUp={() => { const d = drag.current; drag.current = null; if (d?.last) s.settle(setMany, { ids: [item.id], at: item.start + now, values: d.last }); }}
        onPointerCancel={() => { drag.current = null; s.settle(null); }}
      >
        <path ref={spectrum} className="fill-[#37574b]" />
        {[100, 1000, 10_000].map((f) => <g key={f}><path d={`M${toX(f)} 0V${H}`} className="stroke-line" /><text x={toX(f) + 3} y={H - 4} className="fill-muted text-[9px]">{f < 1000 ? f : `${f / 1000}k`}</text></g>)}
        {[-12, 0, 12].map((v) => <path key={v} d={`M0 ${toY(v)}H${W}`} className={v ? 'stroke-line/60' : 'stroke-line'} />)}
        <path d={curve} className="fill-none stroke-accent stroke-2" />
        {bands.map((b) => b.type !== 'off' && (
          <g key={b.n} className="cursor-grab" onPointerDown={(e) => { if (e.button !== 0) return; onBand(b.n); if (readOnly) return; svg.current!.setPointerCapture(e.pointerId); drag.current = { n: b.n, last: null }; }}
            onDoubleClick={() => !readOnly && set(b.n, { gain: 0 }, true)}
            onWheel={(e) => { if (!readOnly && b.n === band) set(b.n, { q: Math.min(18, Math.max(0.1, b.q * Math.exp(-e.deltaY * 0.002))) }, true); }}>
            <circle cx={toX(b.freq)} cy={toY(FLAT.includes(b.type) ? 0 : b.gain)} r={8} className={b.n === band ? 'fill-accent' : 'fill-raised stroke-text'} />
            <text x={toX(b.freq)} y={toY(FLAT.includes(b.type) ? 0 : b.gain) + 3.5} textAnchor="middle" className={`pointer-events-none text-[10px] ${b.n === band ? 'fill-black' : 'fill-text'}`}>{b.n}</text>
          </g>
        ))}
      </svg>
      <div className="flex gap-0.5">
        {bands.map((b) => <button key={b.n} type="button" aria-pressed={b.n === band} aria-label={t('eqBand', { n: b.n })} onClick={() => onBand(b.n)} className={`h-7 flex-1 rounded text-sm hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text ${b.type === 'off' ? 'text-muted/50' : 'text-muted'}`}>{b.n}</button>)}
      </div>
    </div>
  );
}
