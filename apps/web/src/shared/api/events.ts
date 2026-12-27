'use client';

import { serverEventSchema, type ServerEvent } from '@editor/schema';
import { api } from './client';

/**
 * Поток событий с сервера: GET /events. Один на вкладку.
 * Он только ускоряет дело: оборвался поток, и списки снова спрашивают сервер раз в две секунды.
 */
type Listener = (e: ServerEvent) => void;
const listeners = new Set<Listener>();
const onReady = new Set<() => void>();
let source: EventSource | null = null;
let live = false;
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Как часто спрашивать самим. При живом потоке редко: вдруг событие потерялось по дороге. */
export const every = (ms: number) => (live ? ms * 10 : ms);

function open(): void {
  clearTimeout(timer);
  const s = (source = new EventSource('/api/v1/events'));
  s.addEventListener('ready', () => {
    live = true;
    failures = 0;
    // Что случилось, пока потока не было, неизвестно.
    for (const f of onReady) f();
  });
  s.onmessage = (m) => {
    const e = serverEventSchema.safeParse(JSON.parse(String(m.data)));
    if (e.success) for (const f of listeners) f(e.data);
  };
  s.onerror = () => {
    live = false;
    // Обрыв браузер чинит сам. Закрылся совсем: сервер ответил отказом, скорее всего истёк вход.
    if (s.readyState !== EventSource.CLOSED || source !== s) return;
    timer = setTimeout(() => {
      // Обычный запрос обновит вход, если его можно обновить. Не вышло: человек не вошёл, и поток ему не нужен.
      api('/me').then(() => { if (listeners.size) open(); }, () => { if (listeners.size) timer = setTimeout(open, 60_000); });
    }, Math.min(60_000, 2000 * 2 ** failures++));
  };
}

export function listenServer(f: Listener, ready: () => void): () => void {
  listeners.add(f);
  onReady.add(ready);
  if (!source) open();
  return () => {
    listeners.delete(f);
    onReady.delete(ready);
    if (listeners.size) return;
    clearTimeout(timer);
    source?.close();
    source = null;
    live = false;
  };
}
