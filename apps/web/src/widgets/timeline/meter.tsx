'use client';

import { toDb } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { useEditor } from '@/features/editor';

const LOW = -60;
/** Столбики уровня справа от таймлайна (AU-08). Щелчок открывает подробные измерители. */
export function MeterStrip() {
  const t = useTranslations('look');
  const s = useEditor();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const hold = [0, 1, 2, 3, 4, 5].map(() => ({ level: 0, peak: 0, at: 0 }));
    let quiet = 0;
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const c = canvas.current;
      const lv = s.program?.mixer.meters.read();
      if (!c || !lv) return;
      const now = performance.now();
      // Всё давно тихо: не перерисовываем зря.
      quiet = lv.all.some((v) => v > 0) ? 0 : quiet + 1;
      if (quiet > 240 && c.dataset.drawn) return;
      c.dataset.drawn = '1';
      const k = devicePixelRatio || 1;
      const [w, h] = [c.clientWidth, c.clientHeight];
      if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
      const g = c.getContext('2d')!;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.clearRect(0, 0, w, h);
      const y = (db: number) => 6 + ((Math.max(LOW, Math.min(0, db)) / LOW) * (h - 12));
      const shade = g.createLinearGradient(0, y(0), 0, y(LOW));
      shade.addColorStop(0, '#f08a7e'); shade.addColorStop(0.05, '#f08a7e'); shade.addColorStop(0.1, '#f0c23c'); shade.addColorStop(0.3, '#7fc98f'); shade.addColorStop(1, '#4c7d63');
      // Стерео двумя широкими столбиками, 5.1 шестью узкими.
      const [gap, bar] = lv.all.length > 2 ? [3.3, 2.6] : [10, 8];
      c.dataset.channels = String(lv.all.length);
      lv.all.forEach((v, i) => {
        const m = hold[i]!;
        m.level = Math.max(v, m.level * 0.9);
        if (v >= m.peak || now - m.at > 1500) { m.peak = v; m.at = now; }
        const x = 6 + i * gap;
        g.fillStyle = '#191919';
        g.fillRect(x, 6, bar, h - 12);
        g.fillStyle = shade;
        const top = y(toDb(m.level));
        g.fillRect(x, top, bar, h - 6 - top);
        if (m.peak > 0.001) { g.fillStyle = m.peak >= 1 ? '#f08a7e' : '#e6e6e6'; g.fillRect(x, y(toDb(m.peak)), bar, 1.5); }
      });
      g.fillStyle = '#a8a8a8';
      g.font = '9px system-ui, sans-serif';
      g.textBaseline = 'middle';
      for (const db of h > 160 ? [0, -6, -12, -18, -24, -36, -48] : [0, -12, -24, -48]) g.fillText(String(-db), 28, y(db));
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [s]);
  return <button type="button" aria-label={t('openMeters')} title={t('openMeters')} onClick={() => s.setSide('scopes')} className="w-12 shrink-0 border-l border-line bg-panel max-sm:hidden"><canvas ref={canvas} className="size-full" /></button>;
}
