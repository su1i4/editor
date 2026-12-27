import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach } from 'node:test';
import type { CaptionStyle, Graphic, Item, Shape, TextBlock } from '@editor/schema';
import { defaultMotion, newEffect } from '@editor/timeline';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { CPU, publicEnv } from '../src/browser.js';

/** Картинку проверяем на настоящем движке: каждый эффект, режимы наложения, LUT, маски, движение, титры. */
/** Как в движке: титр, фигура или субтитр. */
export type Art = { text?: TextBlock; shape?: Shape; graphic: Graphic; dock?: { side: 'top' | 'center' | 'bottom'; margin: number } };
export type Picture = { width: number; height: number; data: string };
export type LookIn = Partial<Pick<Item, 'opacity' | 'blend' | 'effects' | 'masks'>> & { motion?: Partial<Item['motion']>; kind?: 'media' | 'adjustment' | 'graphic'; /** Номер слоя, который задаёт форму. */ matte?: { lane: number; by: 'alpha' | 'luma'; inverted: boolean } };
export type LayerIn = { look: LookIn; art?: Art; /** Реплика, вид дорожки, размер кадра: собирает движок. */ caption?: [NonNullable<Item['caption']>, CaptionStyle, { width: number; height: number }]; duration?: number; role?: 'in' | 'out'; next?: { picture: Picture; weight: number; flow?: boolean }; fix?: number[]; picture?: Picture; steady?: { from: number; step: number; aspect: number; rolling: number; k: number[] }; silhouette?: Picture; veiled?: boolean; past?: Record<number, Picture> };
export const [W, H] = [480, 270];
let browser: Browser;
let page: Page;
export const dir = mkdtempSync(path.join(tmpdir(), 'bench-'));
const script = readFileSync(new URL('../bench.js', import.meta.url));
const shaper = readFileSync(new URL('../harfbuzz.wasm', import.meta.url));
const server = createServer((q, r) => (q.url === '/harfbuzz.wasm' ? r.setHeader('content-type', 'application/wasm').end(shaper) : q.url === '/bench.js' ? r.setHeader('content-type', 'text/javascript').end(script) : r.setHeader('content-type', 'text/html').end('<!doctype html><script type="module" src="/bench.js"></script>')));
export const call = <T>(f: string, ...a: unknown[]): Promise<T> => page.evaluate((name, args) => (globalThis as any).bench[name](...args), f, a) as Promise<T>;

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  browser = await puppeteer.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--no-sandbox', '--autoplay-policy=no-user-gesture-required', ...CPU], env: publicEnv() });
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  await page.waitForFunction('globalThis.bench');
});
beforeEach(() => call('open', { width: W, height: H, alpha: false, copy: false }));
after(async () => {
  await browser.close();
  server.close();
});

export function picture(width: number, height: number, f: (x: number, y: number) => number[]): Picture {
  const b = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r = 0, g = 0, bl = 0, a = 255] = f(x, y);
    b.set([r, g, bl, a], (y * width + x) * 4);
  }
  return { width, height, data: b.toString('base64') };
}
export const look = (l: LookIn = {}) => ({ kind: 'media', opacity: { value: 1 }, blend: 'normal', effects: [], masks: [], ...l, motion: { ...defaultMotion(), ...l.motion } });
export async function draw(layers: LayerIn[], tick = 80_000, size = [W, H], more: { lose?: number } = {}): Promise<Buffer> {
  return Buffer.from(await call<string>('draw', { width: size[0], height: size[1], tick, ...more, layers: layers.map((l) => ({ ...l, look: look(l.look) })) }), 'base64');
}
export const at = (b: Buffer, x: number, y: number, w = W) => [...b.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)];
export const mean = (a: Buffer, b: Buffer) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return (s / a.length) * (4 / 3); };
export const effect = (type: string, params: Record<string, unknown> = {}, more: object = {}) => { const e = newEffect(type, type, 42); for (const [k, v] of Object.entries(params)) e.params[k] = { value: v }; return { ...e, ...more }; };
