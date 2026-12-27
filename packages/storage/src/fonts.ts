import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Storage } from './index.js';

export const fontPrefix = (workspaceId: string, fontId: string) => `fonts/${workspaceId}/${fontId}/`;

export type RemoteFont = { path: string; sha256: string; size: number };
/** Основной шрифт лежит в коде: титры работают и без интернета. */
const LOCAL: Record<string, string> = { 'ofl/golostext/GolosText[wght].ttf': 'GolosText.ttf' };

const running = new Map<string, Promise<Buffer>>();
/** Файл витрины Google Fonts: первый раз скачивается и сверяется, дальше живёт в нашем хранилище. */
export function catalogFont(storage: Storage, font: RemoteFont, commit: string): Promise<Buffer> {
  let job = running.get(font.sha256);
  if (!job) {
    job = load(storage, font, commit).finally(() => running.delete(font.sha256));
    running.set(font.sha256, job);
  }
  return job;
}
async function load(storage: Storage, font: RemoteFont, commit: string): Promise<Buffer> {
  const local = LOCAL[font.path];
  if (local) return readFile(new URL(`../fonts/${local}`, import.meta.url));
  const key = `fonts/catalog/${font.sha256}.ttf`;
  const saved = await storage.bytes(key);
  if (saved?.length === font.size) return saved;
  const url = `https://raw.githubusercontent.com/google/fonts/${commit}/${font.path.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Шрифт ${font.path}: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== font.sha256) throw new Error(`Шрифт ${font.path}: файл не тот`);
  await storage.put(key, bytes, 'font/ttf');
  return bytes;
}
