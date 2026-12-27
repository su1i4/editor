'use client';

import type { ReactNode } from 'react';
import { keyLabel } from './hotkeys';

/** Тип данных при перетаскивании файлов медиатеки. */
export const DRAG = 'application/x-editor-media';

/** Тип данных при перетаскивании эффекта на клип. */
export const DRAG_EFFECT = 'application/x-editor-effect';

export const DRAG_TRANSITION = 'application/x-editor-transition';

export function IconButton({ label, hot, on, children, ...p }: { label: string; hot?: string; on?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  const title = hot ? `${label} (${keyLabel(hot)})` : label;
  return (
    <button type="button" title={title} aria-label={label} aria-pressed={on} {...p} className="grid h-8 min-w-8 place-items-center rounded px-1.5 text-muted hover:bg-raised hover:text-text disabled:opacity-40 aria-pressed:text-accent">
      {children}
    </button>
  );
}
export const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden><path d={d} /></svg>;
