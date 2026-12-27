'use client';

import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { useEditor, useEditorState } from '@/features/editor';

/** Эталонный кадр поверх монитора, край шторки тянется мышью и стрелками (CC-18). */
export function Compare() {
  const t = useTranslations('look');
  const s = useEditor();
  const r = useEditorState((x) => x.reference);
  const box = useRef<HTMLDivElement>(null);
  if (!r?.on) return null;
  const set = (split: number) => s.setReference({ ...r, split: Math.min(1, Math.max(0, split)) });
  return (
    <div ref={box} className="pointer-events-none absolute inset-0">
      <img src={r.url} alt={t('reference')} className="absolute inset-0 size-full object-contain" style={{ clipPath: `inset(0 ${(1 - r.split) * 100}% 0 0)` }} />
      <div
        role="slider" tabIndex={0} aria-label={t('split')} aria-valuenow={Math.round(r.split * 100)} aria-valuemin={0} aria-valuemax={100}
        className="pointer-events-auto absolute inset-y-0 -ml-2 w-4 cursor-ew-resize touch-none" style={{ left: `${r.split * 100}%` }}
        onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const b = box.current!.getBoundingClientRect(); set((e.clientX - b.left) / b.width); }}
        onKeyDown={(e) => { const by = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key]; if (by) { e.preventDefault(); e.stopPropagation(); set(r.split + by); } }}
      >
        <span className="mx-auto block h-full w-0.5 bg-accent" />
      </div>
    </div>
  );
}
