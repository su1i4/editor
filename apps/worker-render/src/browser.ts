import puppeteer, { type Browser } from 'puppeteer-core';
import type { Chunk, PageReply } from './contract.js';

export type BrowserOptions = { chromePath?: string; gpu: boolean; sandbox: boolean };

/** Ошибка страницы с кодом, который поймёт интерфейс. */
export class PageError extends Error {
  constructor(readonly code: string, message: string, readonly where?: unknown) {
    super(message);
  }
}

const GPU = ['--use-angle=vulkan', '--enable-features=Vulkan,WebGPU', '--ignore-gpu-blocklist'];
export const CPU = ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'];

/** Браузер открывает чужие файлы, поэтому ключи хранилища и базы ему не передаём. */
export const publicEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/DATABASE|REDIS|S3_|SECRET|SMTP|PASSWORD|TOKEN|KEY/i.test(k)));

/** Память процессов Chrome по видам, МБ. Только Linux: там и живёт сервер. */
async function memoryOf(root: number | undefined): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (!root || process.platform !== 'linux') return out;
  const { readdir, readFile } = await import('node:fs/promises');
  const all = await Promise.all((await readdir('/proc')).filter((p) => /^\d+$/.test(p)).map(async (p) => {
    try {
      const [status, cmd] = await Promise.all([readFile(`/proc/${p}/status`, 'utf8'), readFile(`/proc/${p}/cmdline`, 'utf8')]);
      const n = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? 0);
      return [{ pid: +p, parent: n('PPid'), rss: n('VmRSS') / 1024, kind: /--type=([\w-]+)/.exec(cmd)?.[1] ?? 'browser' }];
    } catch { return []; }
  })).then((x) => x.flat());
  const mine = new Set([root]);
  for (let grew = true; grew;) { grew = false; for (const p of all) if (mine.has(p.parent) && !mine.has(p.pid)) { mine.add(p.pid); grew = true; } }
  for (const p of all) if (mine.has(p.pid)) out[p.kind] = Math.round((out[p.kind] ?? 0) + p.rss);
  return out;
}

export class RenderPage {
  /** Последнее, что сказали страница и сам Chrome. Нужно только при сбое. */
  private readonly tail: string[] = [];
  private constructor(private readonly browser: Browser, private readonly call: <T>(f: string, arg?: unknown) => Promise<T>) {}
  private note(who: string, text: string): void {
    // Подписанные ссылки в журнал не попадают.
    this.tail.push(`${new Date().toISOString().slice(11, 23)} ${who}: ${text.replace(/([?&](?:X-Amz-[\w-]+|key)=)[^&\s]+/gi, '$1…').slice(0, 600)}`);
    if (this.tail.length > 60) this.tail.shift();
  }

  static async open(url: string, o: BrowserOptions): Promise<RenderPage> {
    let browser: Browser;
    try {
      browser = await puppeteer.launch({
        ...(o.chromePath ? { executablePath: o.chromePath } : { channel: 'chrome' }),
        headless: true,
        // Кусок может рисоваться долго, поэтому общий предел у задачи, а не у вызова.
        protocolTimeout: 0,
        args: [
          '--enable-unsafe-webgpu', ...(o.gpu ? GPU : CPU), ...(o.sandbox ? [] : ['--no-sandbox']), '--disable-dev-shm-usage',
          '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-background-networking', '--disable-component-update', '--mute-audio',
        ],
        env: publicEnv(),
      });
    } catch (e) {
      throw new PageError('RENDER_FAILED', `Chrome не запустился. Поставьте Google Chrome или укажите CHROME_PATH. ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const page = await browser.newPage();
      await page.goto(url);
      await page.waitForFunction('globalThis.page');
      const call = <T>(f: string, arg?: unknown) => page.evaluate((name, a) => (globalThis as never as { page: Record<string, (x: unknown) => unknown> }).page[name]!(a), f, arg) as Promise<T>;
      const r = new RenderPage(browser, call);
      page.on('console', (m) => { if (['error', 'warn'].includes(m.type())) r.note('консоль', m.text()); });
      page.on('pageerror', (e) => r.note('страница', e instanceof Error ? (e.stack ?? e.message) : String(e)));
      page.on('error', (e) => r.note('вкладка упала', e.message));
      page.on('requestfailed', (q) => r.note('запрос', `${q.method()} ${q.url()} ${q.failure()?.errorText ?? ''}`));
      browser.process()?.stderr?.on('data', (b: Buffer) => { for (const l of b.toString().split('\n')) if (/ERROR|FATAL|gpu|dawn|vulkan/i.test(l) && !/dbus|gcm|network_service/i.test(l)) r.note('chrome', l); });
      browser.process()?.on('exit', (code, signal) => r.note('chrome', `вышел: код ${code}, сигнал ${signal}`));
      await r.ask('open');
      return r;
    } catch (e) {
      await browser.close().catch(() => {});
      throw e;
    }
  }

  private async ask(f: string, arg?: unknown): Promise<void> {
    const r = await this.call<PageReply>(f, arg);
    if (!r.ok) throw new PageError(r.error.code, r.error.message, r.where);
  }
  /** Всё, что поможет понять сбой. Зовём до закрытия браузера. */
  async story(): Promise<{ chrome: string; memoryMb: Record<string, number>; tail: string[] }> {
    const quick = <T>(p: Promise<T>, or: T) => Promise.race([p.catch(() => or), new Promise<T>((r) => setTimeout(() => r(or), 3000))]);
    return { chrome: await quick(this.browser.version(), 'не отвечает'), memoryMb: await memoryOf(this.browser.process()?.pid), tail: [...this.tail] };
  }
  frames(c: Chunk): Promise<void> { return this.ask('frames', c); }
  sound(): Promise<void> { return this.ask('sound'); }
  async close(): Promise<void> {
    await Promise.race([this.browser.close(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    this.browser.process()?.kill('SIGKILL');
  }
}
