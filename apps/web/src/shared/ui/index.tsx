'use client';

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

const VARIANT = {
  primary: 'bg-accent text-on-accent font-semibold hover:bg-accent-hover',
  plain: 'bg-raised hover:bg-raised-hover',
  quiet: 'hover:bg-raised',
  danger: 'bg-raised text-bad hover:bg-raised-hover',
};
export const buttonClass = (variant: keyof typeof VARIANT = 'plain') =>
  cx('inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-3.5 disabled:opacity-50', VARIANT[variant]);

export function Button({ variant = 'plain', className, type = 'button', ...p }: ComponentProps<'button'> & { variant?: keyof typeof VARIANT }) {
  return <button type={type} className={cx(buttonClass(variant), className)} {...p} />;
}

const FIELD = 'min-h-10 w-full rounded-md border border-line bg-bg px-3 aria-invalid:border-bad';

export function TextField({ label, hint, invalid, ...p }: ComponentProps<'input'> & { label: string; hint?: string; invalid?: boolean }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id}>{label}</label>
      <input id={id} className={FIELD} aria-invalid={invalid || undefined} aria-describedby={hint ? `${id}-h` : undefined} {...p} />
      {hint && <p id={`${id}-h`} className={cx('text-sm', invalid ? 'text-bad' : 'text-muted')}>{hint}</p>}
    </div>
  );
}

export function SelectField({ label, hideLabel, children, ...p }: ComponentProps<'select'> & { label: string; hideLabel?: boolean }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>{label}</label>
      <select id={id} className={FIELD} {...p}>{children}</select>
    </div>
  );
}

export const FormError = ({ children }: { children: ReactNode }) =>
  children ? <p role="alert" className="text-bad">{children}</p> : null;

export const Spinner = ({ label }: { label: string }) => (
  <p role="status" className="py-16 text-center text-muted">{label}</p>
);

export function Dialog({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (open) ref.current?.showModal();
    else ref.current?.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // React поднимает close вложенного окна к внешнему: закрылось бы и оно.
      onClose={(e) => e.target === e.currentTarget && onClose()}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className={cx('m-auto rounded-lg', wide ? 'w-[min(56rem,calc(100vw-2rem))]' : 'w-[min(28rem,calc(100vw-2rem))]', 'border border-line bg-panel p-0 text-left text-text backdrop:bg-black/60')}
    >
      {open && (
        <div className="grid gap-5 p-6">
          <h2 id={titleId} className="text-lg font-semibold break-words">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

export type MenuItem = { label: string; onSelect: () => void; danger?: boolean };

export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Верхний слой браузера: меню не обрежет ни карточка, ни прокрутка.
    const list = menu.current!;
    list.showPopover();
    const b = button.current!.getBoundingClientRect();
    const { width, height } = list.getBoundingClientRect();
    list.style.left = `${Math.max(8, Math.min(b.right - width, innerWidth - width - 8))}px`;
    list.style.top = `${b.bottom + height + 12 > innerHeight && b.top > height + 12 ? b.top - height - 4 : b.bottom + 4}px`;
    list.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', outside);
    addEventListener('scroll', close, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', outside);
      removeEventListener('scroll', close, { capture: true });
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Tab') return setOpen(false);
    if (e.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...root.current!.querySelectorAll<HTMLElement>('[role=menuitem]')];
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button ref={button} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="grid size-9 place-items-center rounded-md hover:bg-raised-hover">
        <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden><circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" /></svg>
      </button>
      {open && (
        <div ref={menu} role="menu" popover="manual" className="fixed inset-auto m-0 min-w-44 rounded-md text-text open:grid border border-line bg-raised py-1 shadow-lg shadow-black/40">
          {items.map((i) => (
            <button key={i.label} type="button" role="menuitem" className={cx('px-3.5 py-2 text-left hover:bg-raised-hover', i.danger && 'text-bad')} onClick={() => { setOpen(false); button.current?.focus(); i.onSelect(); }}>
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
