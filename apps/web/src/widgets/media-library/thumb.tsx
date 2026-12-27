'use client';

import type { AssetKind, SpriteInfo } from '@editor/schema';
import { useState } from 'react';

const ICON: Record<AssetKind | 'unknown', string> = {
  video: 'M4 5h11v10H4zM16 9l4-2.500v7L16 11z',
  audio: 'M9 17a2.500 2.500 0 1 1-1.500-2.300V5l9-2v10.500a2.500 2.500 0 1 1-1.500-2.300V6.500L9 8z',
  image: 'M3 4h18v14H3zM5 16h14l-5-7-3.500 4.500L8 11z',
  unknown: 'M6 2h8l4 4v14H6z',
};

/** Движение курсора по миниатюре проматывает ролик (MD-11). */
export function Thumb({ poster, sprite, kind }: { poster: string | null; sprite: (SpriteInfo & { url: string }) | null; kind: AssetKind | null }) {
  const [cell, setCell] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  return (
    <div
      className="relative grid aspect-video place-items-center overflow-hidden rounded-t-lg bg-black"
      onPointerMove={(e) => {
        if (!sprite || e.pointerType === 'touch') return;
        const r = e.currentTarget.getBoundingClientRect();
        setCell(Math.min(sprite.count - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * sprite.count))));
      }}
      onPointerLeave={() => setCell(null)}
    >
      {poster ? (
        <img src={poster} alt="" crossOrigin="anonymous" loading="lazy" draggable={false} className="absolute inset-0 size-full object-contain" />
      ) : (
        <svg viewBox="0 0 24 20" className="w-10 fill-muted" aria-hidden><path d={ICON[kind ?? 'unknown']} /></svg>
      )}
      {sprite && cell !== null && (
        <>
          <div className="absolute inset-0 grid place-items-center bg-black" style={{ visibility: loaded ? 'visible' : 'hidden' }}>
            <div
              className="relative max-h-full max-w-full overflow-hidden"
              style={{ aspectRatio: `${sprite.width} / ${sprite.height}`, ...(sprite.width / sprite.height > 16 / 9 ? { width: '100%' } : { height: '100%' }) }}
            >
              <img
                src={sprite.url} alt="" crossOrigin="anonymous" draggable={false} onLoad={() => setLoaded(true)}
                className="absolute max-w-none"
                style={{
                  width: `${sprite.columns * 100}%`, height: `${sprite.rows * 100}%`,
                  left: `${-(cell % sprite.columns) * 100}%`, top: `${-Math.floor(cell / sprite.columns) * 100}%`,
                }}
              />
            </div>
          </div>
          <div className="absolute inset-y-0 w-px bg-accent" style={{ left: `${((cell + 0.5) / sprite.count) * 100}%` }} />
        </>
      )}
    </div>
  );
}
