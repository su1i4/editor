import puppeteer, { type Browser } from 'puppeteer-core';
import type { Chunk, PageReply } from './contract.js';

export type BrowserOptions = { chromePath?: string; gpu: boolean; sandbox: boolean };

/** Ошибка страницы с кодом, который поймёт интерфейс. */
export class PageError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const GPU = ['--use-angle=vulkan', '--enable-features=Vulkan,WebGPU', '--ignore-gpu-blocklist'];
export const CPU = ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'];

/** Браузер открывает чужие файлы, поэтому ключи хранилища и базы ему не передаём. */
export const publicEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/DATABASE|REDIS|S3_|SECRET|SMTP|PASSWORD|TOKEN|KEY/i.test(k)));

export class RenderPage {
  private constructor(private readonly browser: Browser, private readonly call: <T>(f: string, arg?: unknown) => Promise<T>) {}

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
      await r.ask('open');
      return r;
    } catch (e) {
      await browser.close().catch(() => {});
      throw e;
    }
  }

  private async ask(f: string, arg?: unknown): Promise<void> {
    const r = await this.call<PageReply>(f, arg);
    if (!r.ok) throw new PageError(r.error.code, r.error.message);
  }
  frames(c: Chunk): Promise<void> { return this.ask('frames', c); }
  sound(): Promise<void> { return this.ask('sound'); }
  async close(): Promise<void> {
    await Promise.race([this.browser.close(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    this.browser.process()?.kill('SIGKILL');
  }
}
