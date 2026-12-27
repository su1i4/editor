import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, createWriteStream, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpus, platform, release, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

/**
 * node run.mjs <папка с роликами> <куда писать отчёт>
 * RUNS=3, MODE=quick|long|first, MINUTES=5. ALLOW_CPU=1 разрешает программную картинку: так проверяют сам замер, а не скорость.
 */
const [media = 'media', outDir = '.'] = process.argv.slice(2);
const RUNS = Number(process.env.RUNS ?? 3);
const MODE = process.env.MODE ?? 'quick';
const MINUTES = Number(process.env.MINUTES ?? 5);
const CPU_OK = process.env.ALLOW_CPU === '1';
/** Раз в сколько миллисекунд править ролик во время долгой игры. 0: не править. */
const EDITS = Number(process.env.EDITS ?? 0);
const PLAY = Number(process.env.PLAY ?? 19);
const here = path.dirname(fileURLToPath(import.meta.url));

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.ts': 'text/javascript', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.ttf': 'font/ttf' };
/** Иконка вкладки, как у настоящего сайта. */
const icon = true;
const server = createServer((q, r) => {
  r.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  r.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const name = path.basename(q.url ?? '/');
  if (name === 'favicon.ico') return void (icon ? r.setHeader('content-type', 'image/svg+xml').end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#f0a83c"/><path d="M12 9l12 7-12 7z" fill="#191919"/></svg>') : r.writeHead(204).end());
  if (!name) return void r.setHeader('content-type', 'text/html').end('<!doctype html><link rel="icon" href="/favicon.ico"><body style="margin:0;background:#111"><canvas width="1920" height="1080" style="width:100vw"></canvas><script type="module" src="/page.js"></script>');
  if (q.method === 'POST' && q.url === '/save/export.mp4') return void q.pipe(createWriteStream(path.join(outDir, 'export.mp4'))).on('finish', () => r.end());
  // Движок просит свои воркеры по имени исходника.
  const file = q.url!.startsWith('/media/') ? path.join(media, name) : path.join(here, name.replace(/\.ts$/, '.js'));
  try {
    r.setHeader('content-type', TYPES[path.extname(name)] ?? 'application/octet-stream').setHeader('content-length', statSync(file).size);
    createReadStream(file).pipe(r);
  } catch {
    r.removeHeader('content-length');
    r.writeHead(404).end();
  }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

const flags = ['--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-size=1600,1000', '--no-first-run',
  ...(CPU_OK ? ['--no-sandbox', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'] : [])];
const launch = () => puppeteer.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' as const }), headless: false, defaultViewport: null, protocolTimeout: 15 * 60_000, args: flags });

/** Память всех процессов этого Chrome, МБ. */
async function memory(browser: Browser): Promise<Record<string, number>> {
  const root = browser.process()!.pid!;
  const rows = (await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,rss=,command='], { maxBuffer: 1 << 26 })).stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null);
  const mine = new Set([root]);
  for (let grew = true; grew;) { grew = false; for (const m of rows) if (mine.has(+m[2]!) && !mine.has(+m[1]!)) { mine.add(+m[1]!); grew = true; } }
  const out: Record<string, number> = { total: 0 };
  for (const m of rows) if (mine.has(+m[1]!)) { const kind = /--type=([\w-]+)/.exec(m[4]!)?.[1] ?? 'browser'; out[kind] = (out[kind] ?? 0) + +m[3]! / 1024; out.total! += +m[3]! / 1024; }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v)]));
}

/** Куча страницы и каждого воркера после уборки мусора, МБ. Растёт она, значит это утечка, а не мусор. */
async function heaps(page: Page): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const read = async (name: string, s: { send: (m: never) => Promise<unknown> }) => {
    const send = s.send.bind(s) as (m: string) => Promise<{ usedSize: number; embedderHeapUsedSize?: number; backingStorageSize?: number }>;
    await send('HeapProfiler.collectGarbage');
    const h = await send('Runtime.getHeapUsage');
    out[name] = Math.round(h.usedSize / 1e4) / 100;
    if (h.backingStorageSize !== undefined) out[`${name} буферы`] = Math.round(h.backingStorageSize / 1e4) / 100;
  };
  const cdp = await page.createCDPSession();
  await read('страница', cdp as never);
  await cdp.detach();
  for (const w of page.workers()) await read(path.basename(w.url()), w.client as never).catch(() => {});
  return out;
}

async function gpuOf(browser: Browser) {
  const cdp = await browser.target().createCDPSession();
  const { gpu, modelName } = await cdp.send('SystemInfo.getInfo');
  const status = gpu.featureStatus as Record<string, string> | undefined;
  return { modelName, devices: gpu.devices.map((d) => `${d.vendorString} ${d.deviceString}`.trim()), driver: (gpu.auxAttributes as Record<string, unknown> | undefined)?.glRenderer, status, videoDecoding: gpu.videoDecoding.map((v) => `${v.profile} до ${v.maxResolution.width}×${v.maxResolution.height}`), videoEncoding: gpu.videoEncoding.map((v) => v.profile) };
}

type Call = <T = any>(f: string, a?: unknown) => Promise<T>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function session<T>(work: (call: Call, browser: Browser, page: Page) => Promise<T>): Promise<T> {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.error('Ошибка страницы:', e));
    page.on('console', (m) => { if (m.type() === 'error') console.error('Консоль:', m.text()); });
    await page.goto(url);
    await page.waitForFunction('globalThis.bench', { timeout: 30_000 });
    return await work((f, a) => page.evaluate((n, x) => (globalThis as never as { bench: Record<string, (x: unknown) => unknown> }).bench[n]!(x), f, a) as Promise<never>, browser, page);
  } finally {
    await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    browser.process()?.kill('SIGKILL');
  }
}

const say = (s: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
/** Отдельный провал не должен съедать остальные цифры. */
async function part<T>(name: string, f: () => Promise<T>): Promise<T | { error: string }> {
  const t0 = Date.now();
  try { const r = await f(); say(`${name}: ${((Date.now() - t0) / 1000).toFixed(1)} с`); return r; } catch (e) { const error = e instanceof Error ? e.message : String(e); say(`${name}: ОШИБКА ${error}`); return { error }; }
}

const report: Record<string, unknown> = { at: new Date().toISOString(), commit: process.env.GITHUB_SHA ?? null, machine: { platform: platform(), release: release(), cpu: cpus()[0]?.model, cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) }, mode: MODE };
let software = false;
const runs: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
let long: { seconds: number; samples: { at: number; expected: number; lost: number; dropped: Record<string, number>; driftMs: number; openFrames: number; memory: Record<string, number> }[] } | null = null;

await session(async (call, browser) => {
  const info = await call('info');
  const gpu = await gpuOf(browser);
  report.browser = { version: await browser.version(), ...info, gpu, refreshHz: await call('refresh') };
  const a = info.adapter as { vendor: string; architecture: string; description: string };
  software = /swiftshader|llvmpipe|software|basic render/i.test(JSON.stringify([a, gpu.devices, gpu.driver])) || (gpu.status?.webgpu ?? '').includes('software');
  report.software = software;
  report.metal = a.vendor === 'apple' || /metal|apple/i.test(JSON.stringify([a, gpu.driver]));
  say(`Видеокарта: ${JSON.stringify(a)}, ${JSON.stringify(gpu.devices)}, ${String(gpu.driver)}`);
  say(`Статус: ${JSON.stringify(gpu.status)}`);
  if (software && !CPU_OK) return;
  if (MODE === 'quick') { report.decoders = await part('Декодер', () => call('decoders')); report.loads = await part('Цена эффектов', () => call('loads')); }
});

if (software && !CPU_OK) {
  finish('Картинку считает процессор, а не видеокарта. Замер остановлен: эти цифры ничего не говорят о плеере.');
  process.exit(1);
}

/** macOS помнит собранные шейдеры между запусками. Стираем: у человека первый раз всегда холодный. */
function dropShaders() {
  if (platform() !== 'darwin') return;
  const cache = execFileSync('getconf', ['DARWIN_USER_CACHE_DIR']).toString().trim();
  for (const d of readdirSync(cache).filter((x) => /chrome|metal/i.test(x))) rmSync(path.join(cache, d), { recursive: true, force: true });
}

/** Что в Chrome занимало больше 6 мс рядом с началом первой игры. */
function busy(trace: Uint8Array): string[] {
  const { traceEvents: all } = JSON.parse(Buffer.from(trace).toString()) as { traceEvents: { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: { name?: string } & Record<string, unknown> }[] };
  const names = new Map(all.filter((e) => e.ph === 'M' && (e.name === 'thread_name' || e.name === 'process_name')).map((e) => [`${e.name[0]}${e.pid}/${e.name === 'thread_name' ? e.tid : ''}`, e.args?.name ?? '']));
  const from = all.find((e) => e.name === 'shown')?.ts ?? 0;
  const lines = new Map<string, { at: number; dur: number; names: string[] }>();
  for (const e of all.filter((e) => e.ph === 'X' && (e.dur ?? 0) > 6000 && e.ts + e.dur! > from - 150_000 && e.ts < from + 700_000).sort((a, b) => a.ts - b.ts || b.dur! - a.dur!)) {
    // Вложенные события одной задачи складываем в строку.
    const key = `${e.pid}/${e.tid}/${Math.round(e.ts / 1000)}/${Math.round(e.dur! / 1000)}`;
    const l = lines.get(key) ?? { at: (e.ts - from) / 1000, dur: e.dur! / 1000, names: [`${names.get(`p${e.pid}/`)} / ${names.get(`t${e.pid}/${e.tid}`)}:`] };
    l.names.push(e.name, ...(e.args && Object.keys(e.args).length && !/RunTask/.test(e.name) ? [JSON.stringify(e.args).slice(0, 100)] : []));
    lines.set(key, l);
  }
  return [...lines.values()].slice(0, 60).map((l) => `${l.at.toFixed(0)} мс, ${l.dur.toFixed(0)} мс: ${l.names.filter((n) => !/^(Thread|Scheduler::RunTask|GpuChannel::Ex|CommandBuffer)/.test(n)).join(' ')}`.slice(0, 420));
}

if (MODE === 'first') {
  for (let i = 0; i < RUNS * 3; i++) {
    const idle = 2500;
    const how = ['как есть', 'без звука', 'со значком заранее'][i % 3]!;
    dropShaders();
    await part(`Первая игра, пауза ${idle}`, () => session(async (call, _browser, page) => {
      const traced = i < 6;
      if (traced) await page.tracing.start({ categories: ['toplevel', 'gpu', 'gpu.dawn', 'media', 'viz', 'devtools.timeline', 'blink.user_timing', 'v8', 'loading', 'cc'] });
      const r = await call('first', { idle, seconds: 3, mute: i % 3 === 1, wake: i % 3 === 2 });
      const show = (x: { dropped: object; places: object; lostPercent: number }) => JSON.stringify([x.dropped, x.places]);
      say(`${how}: первая ${show(r.first)}, вторая ${show(r.second)}`);
      if (traced) for (const l of busy((await page.tracing.stop())!)) console.log(`   ${l}`);
    }));
  }
  server.close();
  process.exit(0);
}

if (MODE === 'long') {
  const heap: { at: number; heap: Record<string, number>; memory: Record<string, number> }[] = [];
  report.heap = heap;
  await part('Долгая игра', () => session(async (call, browser, page) => {
    const seconds = MINUTES * 60;
    long = { seconds, samples: [] };
    await call('longStart', { seconds, editsMs: EDITS });
    const t0 = Date.now();
    // Свидетель со стороны: этот процесс с Chrome не связан. Опоздал он, значит заминка у всей машины.
    const lags: { at: number; lateMs: number }[] = [];
    let due = performance.now() + 20;
    const witness = setInterval(() => { const late = performance.now() - due; if (late > 15) lags.push({ at: Math.round((Date.now() - t0) / 100) / 10, lateMs: Math.round(late) }); due = performance.now() + 20; }, 20);
    while (Date.now() - t0 < seconds * 1000) {
      await new Promise((r) => setTimeout(r, 10_000));
      const s = await call('longState');
      report.edits = s.edits;
      report.quality = Math.min((report.quality as number | undefined) ?? 1, s.stats.quality);
      if (s.failure || !s.playing) throw new Error(s.failure || `Плеер остановился на ${s.at} с`);
      const d = s.stats.dropped;
      long.samples.push({ at: Math.round(s.at), expected: s.stats.expected, lost: d.decoder + d.gpu + d.thread, dropped: d, driftMs: s.stats.clockErrorMs, openFrames: s.stats.openFrames, memory: await memory(browser) });
      // Мусор убираем только в начале и в конце: частая уборка спрятала бы настоящий рост.
      if (long.samples.length === 6 || Date.now() - t0 > seconds * 1000 - 10_000) heap.push({ at: Math.round(s.at), heap: await heaps(page), memory: await memory(browser) });
    }
    clearInterval(witness);
    report.lags = lags;
    report.clockEvents = await call('clockEvents');
    report.leakedFrames = await call('leaks');
  }));
  report.export = await part('Экспорт минуты', () => session((call) => call('export', { seconds: Number(process.env.EXPORT ?? 60) })));
  report.long = long;
} else {
  for (let i = 1; i <= RUNS; i++) {
    say(`Замер ${i} из ${RUNS}`);
    // Каждый раз новый Chrome: прошлый замер не греет кеш следующему.
    dropShaders();
    runs.push(await session(async (call, browser) => (await call('wake'), {
      basic: await part('1080p, один слой', () => call('playback', { kind: 'basic', proxy: false, seconds: Math.min(8, PLAY) })),
      main: await part('3 слоя, прокси', () => call('playback', { kind: 'main', proxy: true, seconds: PLAY })),
      cold: await part('Новые эффекты и переходы', () => call('playback', { kind: 'cold', proxy: true, seconds: PLAY })),
      flow: await part('Замедление с дорисовкой', () => call('playback', { kind: 'flow', proxy: true, seconds: Math.min(10, PLAY) })),
      mixer: await part('Микшер', () => call('playback', { kind: 'mixer', proxy: true, seconds: Math.min(12, PLAY) })),
      track: await part('Трекинг маски', () => call('track')),
      keyed: await part('Хромакей и маска с трекингом', () => call('playback', { kind: 'keyed', proxy: true, seconds: Math.min(12, PLAY) })),
      original: await part('3 слоя, оригинал 4K', () => call('playback', { kind: 'main', proxy: false, seconds: Math.min(12, PLAY) })),
      // Последним из игры: правки идут по таймеру, пока открыта страница, но только во время игры.
      edited: await part('Правки во время игры', () => call('playback', { kind: 'main', proxy: true, seconds: Math.min(60, PLAY * 3), quality: 0, editsMs: 1000 })),
      response: await part('Старт и перемотка', () => call('response', { starts: Number(process.env.STARTS ?? 10), seeks: Number(process.env.SEEKS ?? 30) })),
      export: await part('Экспорт', () => call('export', { seconds: Number(process.env.EXPORT ?? 10) })),
      memory: await memory(browser),
      leakedFrames: await call('leaks').catch(() => null),
    })));
  }
  report.runs = runs;
}
finish();
server.close();

function finish(stop = '') {
  const b = report.browser as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const m = report.machine as { cpu: string; cores: number; memoryGb: number };
  const n = (x: unknown, d = 1) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(d) : 'нет');
  const at = (o: unknown, p: string) => p.split('.').reduce<any>((v, k) => v?.[k], o); // eslint-disable-line @typescript-eslint/no-explicit-any
  const lines = [
    '# Замер движка', '',
    `- Машина: ${m.cpu}, ядер ${m.cores}, памяти ${m.memoryGb} ГБ`,
    `- Chrome: ${b.version}, экран ${b.screen}, перерисовка ${b.refreshHz} раз в секунду`,
    `- WebGPU: ${JSON.stringify(b.adapter)}, драйвер ${b.gpu.driver}. ${software ? '**Программно (SwiftShader)**' : report.metal ? 'Через Metal' : 'Видеокарта, но не Metal'}`,
    `- Кадр в видеокарту: ${b.path === 'external' ? 'без копирования' : 'с копированием'}`,
    `- Декодирование видео по данным Chrome: ${b.gpu.status?.video_decode ?? 'не сообщает'}; профили: ${b.gpu.videoDecoding.join(', ') || 'нет'}`,
    `- Задержка звука: ${n(b.audioLatencyMs)} мс`,
    `- Кодирование: ${b.gpu.status?.video_encode ?? 'не сообщает'}`,
    ...(stop ? ['', `**${stop}**`] : []), '',
  ];
  const d = report.decoders as Record<string, any> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (d && !d.error) {
    lines.push('## Декодер отдельно, кадров в секунду', '', '| Файл | Железо | Процессор | Сам выбрал | Экономно по данным Chrome |', '|---|---|---|---|---|');
    const f = (x: any) => (x === null ? 'не даёт' : x.error ? `ошибка: ${x.error}` : n(x.fps, 0)); // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const [k, v] of Object.entries(d)) lines.push(`| ${k} (${v.codec}, ${v.size}) | ${f(v.hardware)} | ${f(v.software)} | ${f(v.auto)} | ${v.powerEfficient ? 'да' : 'нет'} |`);
    lines.push('');
  }
  const loads = report.loads as Record<string, number> | undefined;
  if (loads && !('error' in loads)) {
    const all = Object.entries(loads).sort((x, y) => y[1] - x[1]);
    lines.push('## Цена эффектов на кадре 1080p, мс', '', `Измерено ${all.length}. Дороже 8 мс: ${all.filter(([, v]) => v >= 8).length}, от 2 до 8 мс: ${all.filter(([, v]) => v >= 2 && v < 8).length}, дешевле: ${all.filter(([, v]) => v < 2).length}.`, '', `Самые дорогие: ${all.slice(0, 15).map(([k, v]) => `${k} ${n(v)}`).join(', ')}.`, '');
  }
  if (runs.length) {
    const rows: [string, string, number, string, number | null][] = [
      ['1 слой 1080p, потеря кадров, %', 'basic.lostPercent', 2, 'до 0,5', 0.5],
      ['3 слоя через прокси, потеря кадров, %', 'main.lostPercent', 2, 'до 0,5', 0.5],
      ['из них декодер', 'main.dropped.decoder', 0, '', null], ['из них видеокарта', 'main.dropped.gpu', 0, '', null], ['из них поток', 'main.dropped.thread', 0, '', null],
      ['видеокарта на кадр, мс, медиана', 'main.gpuMsMedian', 1, 'до 33', 33], ['видеокарта на кадр, мс, p95', 'main.gpuMsP95', 1, '', null],
      ['уход картинки от звука, мс', 'main.driftMs', 1, 'до 20', 20],
      ['Каждые 2 с новый эффект и переход, потеря, %', 'cold.lostPercent', 2, 'до 0,5', 0.5],
      ['из них видеокарта', 'cold.dropped.gpu', 0, '', null], ['из них поток', 'cold.dropped.thread', 0, '', null],
      ['Замедление с дорисовкой 1080p, потеря, %', 'flow.lostPercent', 2, 'до 0,5', 0.5], ['видеокарта на кадр, мс, p95', 'flow.gpuMsP95', 1, 'до 33', 33],
      ['3 слоя и микшер с эффектами, потеря, %', 'mixer.lostPercent', 2, 'до 0,5', 0.5], ['уход картинки от звука, мс', 'mixer.driftMs', 1, 'до 20', 20],
      ['Хромакей и перо с трекингом, потеря, %', 'keyed.lostPercent', 2, 'до 0,5', 0.5], ['видеокарта на кадр, мс, p95', 'keyed.gpuMsP95', 1, 'до 33', 33], ['Трекинг маски, кадров в секунду', 'track.framesPerSecond', 0, '', null],
      ['3 слоя и правка каждую секунду, потеря, %', 'edited.lostPercent', 2, 'до 0,5', 0.5], ['из них декодер', 'edited.dropped.decoder', 0, '', null], ['Качество «Авто» под конец', 'edited.quality', 2, '1', null],
      ['3 слоя из оригиналов 4K, потеря кадров, %', 'original.lostPercent', 2, 'для сведения', null],
      ['Старт, p95, мс', 'response.start.p95', 0, 'до 150', 150],
      ['Перемотка по прокси, p95, мс', 'response.proxy.p95', 0, 'до 100', 100],
      ['Перемотка по оригиналу 4K, p95, мс', 'response.original.p95', 0, 'до 400', 400],
      ['Экспорт 10 минут, минут', 'export.tenMinutes', 1, 'до 5', 5],
      ['из них: кадры, мс', 'export.timings.frames', 0, '', null], ['захват, мс', 'export.timings.capture', 0, '', null], ['кодировщик, мс', 'export.timings.encode', 0, '', null], ['звук, мс', 'export.timings.sound', 0, '', null],
      ['Память Chrome после замера, МБ', 'memory.total', 0, '', null],
      ['Незакрытые кадры', 'leakedFrames', 0, '0', 0],
    ];
    lines.push('## Плеер с эффектами, титром и переходом', '', `| Показатель | ${runs.map((_, i) => `Замер ${i + 1}`).join(' | ')} | Середина | Цель | Итог |`, `|---|${runs.map(() => '---').join('|')}|---|---|---|`);
    for (const [name, p, digits, goal, max] of rows) {
      const xs = runs.map((r) => at(r, p) as number | undefined);
      const ok = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x! - y!) as number[];
      const mid = ok[Math.floor(ok.length / 2)];
      lines.push(`| ${name} | ${xs.map((x) => n(x, digits)).join(' | ')} | ${n(mid, digits)} | ${goal} | ${max === null ? '' : mid !== undefined && ok.length === runs.length && mid <= max ? 'да' : '**нет**'} |`);
    }
    lines.push('', 'Где терялись кадры (секунда ролика и причина):', '', ...runs.flatMap((r, i) => ['basic', 'main', 'cold', 'flow', 'mixer', 'keyed', 'edited', 'original'].map((k) => `- замер ${i + 1}, ${k}: \`${JSON.stringify(at(r, `${k}.places`) ?? {})}\``)), '');
    const errors = runs.flatMap((r, i) => Object.entries(r).filter(([, v]) => (v as { error?: string } | null)?.error).map(([k, v]) => `- замер ${i + 1}, ${k}: ${(v as { error: string }).error}`));
    if (errors.length) lines.push('## Ошибки', '', ...errors, '');
  }
  if (long?.samples.length) {
    const [a, z] = [long.samples[Math.min(5, long.samples.length - 1)]!, long.samples.at(-1)!];
    lines.push('## Долгая игра', '', `Играл ${Math.round(long.seconds / 60)} мин. Потеряно ${z.lost} из ${z.expected} (${n((100 * z.lost) / z.expected, 2)}%): декодер ${z.dropped.decoder}, видеокарта ${z.dropped.gpu}, поток ${z.dropped.thread}.`,
      `Самый большой уход картинки от звука: ${n(z.driftMs)} мс. Память с ${a.at}-й секунды: ${a.memory.total} → ${z.memory.total} МБ (${n((100 * (z.memory.total! - a.memory.total!)) / a.memory.total!)}%). Незакрытых кадров: ${report.leakedFrames}.`, ...(report.edits ? [`Правки во время игры: \`${JSON.stringify(report.edits)}\`. Самое низкое качество картинки: ${n(report.quality, 3)}.`] : []), '',
      '| Секунда | Потеряно | Уход, мс | Память, МБ | Страница и воркеры, МБ | Видеокарта, МБ | Кадров открыто |', '|---|---|---|---|---|---|---|', ...long.samples.filter((_, i, all) => i % Math.max(3, Math.ceil(all.length / 24)) === 0).map((s) => `| ${s.at} | ${s.lost} | ${n(s.driftMs)} | ${s.memory.total} | ${s.memory.renderer} | ${s.memory['gpu-process']} | ${s.openFrames} |`), '');
  }
  const hs = report.heap as { at: number; heap: Record<string, number>; memory: Record<string, number> }[] | undefined;
  if (hs?.length) lines.push('## Куча после уборки мусора, МБ', '', ...hs.map((h) => `- ${h.at} с: ${JSON.stringify(h.heap)}, процессы ${JSON.stringify(h.memory)}`), '');
  const ev = report.clockEvents as { at: number }[] | undefined;
  if (ev) lines.push('## Часы звука', '', `Событий: ${ev.length}`, '', ...ev.slice(0, 120).map((e) => `- \`${JSON.stringify(e)}\``), '');
  if (report.lags) { const l = report.lags as { at: number; lateMs: number }[]; lines.push(`Заминки всей машины (посторонний процесс опоздал больше чем на 15 мс): ${l.length}`, '', `\`${JSON.stringify(l.slice(0, 150).map((x) => [x.at, x.lateMs]))}\``, ''); }
  if (report.export) lines.push('## Экспорт минуты', '', `\`${JSON.stringify(report.export)}\``, '');
  const text = lines.join('\n');
  writeFileSync(path.join(outDir, 'bench.md'), text);
  writeFileSync(path.join(outDir, 'bench.json'), JSON.stringify(report, null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
  console.log(`JSON ${JSON.stringify(report)}`);
}
