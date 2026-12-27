import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PageTask } from './contract.js';

export type Handlers = {
  task: PageTask;
  /** Свежая подписанная ссылка на исходник. null: такого файла нет. */
  sourceUrl: (id: string) => Promise<string | null>;
  lut: (id: string) => Promise<string | null>;
  font: (key: string) => Promise<Buffer | null>;
  frame: (chunk: number, data: Buffer, format: string, stride: number) => Promise<void>;
  sound: (data: Buffer) => Promise<void>;
};

const HTML = '<!doctype html><meta charset="utf-8"><title>render</title><script type="module" src="/page.js"></script>';

const read = async (req: IncomingMessage): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p as Buffer);
  return Buffer.concat(parts);
};

/**
 * Маленький сервер на localhost между страницей и Node. Страница в интернет не ходит:
 * исходники она читает отсюда, и ссылки не успевают протухнуть даже за часы рендера.
 */
export async function openBridge(h: Handlers) {
  const script = await readFile(new URL('../page.js', import.meta.url));
  const shaper = await readFile(new URL('../harfbuzz.wasm', import.meta.url));
  const secret = randomBytes(16).toString('hex');

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://x');
    const [, name, id = ''] = url.pathname.split('/');
    if (url.pathname === '/' && url.searchParams.get('key') === secret) {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `key=${secret}; HttpOnly; SameSite=Strict` }).end(HTML);
      return;
    }
    // Другим программам на этой машине чужие ролики не отдаём.
    if (!req.headers.cookie?.includes(`key=${secret}`)) return void res.writeHead(403).end();
    if (name === 'page.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
    if (name === 'harfbuzz.wasm') return void res.writeHead(200, { 'content-type': 'application/wasm' }).end(shaper);
    if (name === 'font') {
      const bytes = await h.font(decodeURIComponent(id));
      return void (bytes ? res.writeHead(200, { 'content-type': 'font/ttf' }).end(bytes) : res.writeHead(404).end());
    }
    if (name === 'task') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(h.task));
    if (name === 'lut') {
      const cube = await h.lut(decodeURIComponent(id));
      return void (cube === null ? res.writeHead(404).end() : res.writeHead(200, { 'content-type': 'text/plain' }).end(cube));
    }
    if (name === 'source') {
      const at = await h.sourceUrl(decodeURIComponent(id));
      if (!at) return void res.writeHead(404).end();
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const r = await fetch(at, { headers: req.headers.range ? { range: req.headers.range } : {}, signal: gone.signal });
      const keep = ['content-length', 'content-range', 'content-type', 'etag'].flatMap((k) => (r.headers.has(k) ? [[k, r.headers.get(k)!] as const] : []));
      res.writeHead(r.status, { 'accept-ranges': 'bytes', ...Object.fromEntries(keep) });
      if (r.body) await pipeline(Readable.fromWeb(r.body as never), res);
      else res.end();
      return;
    }
    if (req.method === 'POST' && name === 'frames') {
      await h.frame(Number(id), await read(req), String(req.headers['x-format']), Number(req.headers['x-stride']));
      return void res.writeHead(204).end();
    }
    if (req.method === 'POST' && name === 'sound') {
      await h.sound(await read(req));
      return void res.writeHead(204).end();
    }
    res.writeHead(404).end();
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end(e instanceof Error ? e.message : String(e));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/?key=${secret}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
