import type { Player } from './player';
import type { Scene } from './scene';
import { frameDuration, frameToTick, secondsToTicks, tickToFrame, ticksToSeconds, type Tick } from '@editor/schema';

export type Row = { name: string; value: string; target: string; ok: boolean | null };
export type Report = { rows: Row[]; env: Record<string, string>; text: string };

export type LabExport = { file: Blob; videoCodec: string; audioCodec: string | null; capture: 'canvas' | 'readback' | null; openFrames: number };
export type BenchmarkInput = {
  player: Player;
  scene: Scene;
  media: string[];
  ensureProxies: (onProgress: (v: number) => void) => Promise<{ seconds: number | null; sourceSeconds: number }>;
  exportRange: (from: Tick, to: Tick, onProgress: (v: number) => void) => Promise<LabExport>;
  onStep: (label: string, progress: number) => void;
  signal: AbortSignal;
  playSeconds?: number;
  exportSeconds?: number;
  starts?: number;
  seeks?: number;
};

const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * 0.95) - 1)];
};
const ms = (x: number) => `${x.toFixed(0)} мс`;
const wait = (t: number) => new Promise((r) => setTimeout(r, t));

/** Проверяет цели раздела 27 ТЗ, которые можно измерить на прототипе. */
export async function runBenchmark(input: BenchmarkInput): Promise<Report> {
  const { player, scene, signal } = input;
  const playSeconds = Math.min(input.playSeconds ?? 30, ticksToSeconds(scene.duration) - 0.2);
  const exportSeconds = Math.min(input.exportSeconds ?? 20, ticksToSeconds(scene.duration));
  const starts = input.starts ?? 10;
  const seeks = input.seeks ?? 30;
  const rows: Row[] = [];
  let capture = 'нет данных';
  const frames = tickToFrame(scene.duration, scene.fps);
  const step = (label: string, p: number) => {
    signal.throwIfAborted();
    input.onStep(label, p);
  };

  step('Готовлю прокси', 0);
  const proxy = await input.ensureProxies((v) => step('Готовлю прокси', v));
  if (proxy.seconds !== null) {
    rows.push({
      name: 'Создание прокси в браузере',
      value: `${(proxy.sourceSeconds / proxy.seconds).toFixed(1)}× реального времени`,
      target: 'для сведения',
      ok: null,
    });
  }

  // Случайность одинаковая при каждом запуске, иначе замеры нельзя сравнивать.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const measureStarts = async () => {
    const xs: number[] = [];
    for (let i = 0; i < starts; i++) {
      step('Старт воспроизведения', i / starts);
      const from = frameToTick(Math.floor(random() * frames * 0.8), scene.fps);
      await player.seek(from, false);
      xs.push(await player.play(from));
      await wait(150);
      await player.pause();
    }
    return p95(xs);
  };

  const measureSeeks = async (label: string, count: number) => {
    const xs: number[] = [];
    for (let i = 0; i < count; i++) {
      step(label, i / count);
      const t = await player.seek(frameToTick(Math.floor(random() * frames), scene.fps), false);
      if (t !== null) xs.push(t);
    }
    return p95(xs);
  };

  const measurePlayback = async (label: string) => {
    await player.seek(0, false);
    await player.play(0);
    const t0 = performance.now();
    while (performance.now() - t0 < playSeconds * 1000 && player.playing) {
      step(label, (performance.now() - t0) / (playSeconds * 1000));
      await wait(200);
    }
    await player.pause();
    const s = player.lastStats!;
    const lost = s.dropped.decoder + s.dropped.gpu + s.dropped.thread;
    return { ...s, lost, percent: (100 * lost) / Math.max(1, s.expected) };
  };

  const playbackRow = (name: string, r: Awaited<ReturnType<typeof measurePlayback>>, strict: boolean): Row => ({
    name,
    value:
      `${r.percent.toFixed(2)}% (${r.lost} из ${r.expected})` +
      (r.lost ? `: декодер ${r.dropped.decoder}, GPU ${r.dropped.gpu}, поток ${r.dropped.thread}` : ''),
    target: strict ? 'до 0.5%' : 'для сведения',
    ok: strict ? r.percent <= 0.5 : null,
  });

  const target = (name: string, value: number, max: number): Row => ({
    name,
    value: ms(value),
    target: `до ${max} мс`,
    ok: Math.round(value) <= max,
  });

  try {
    player.setUseProxy(true);
    rows.push(target('Старт воспроизведения, p95', await measureStarts(), 150));
    rows.push(target('Перемотка по прокси, p95', await measureSeeks('Перемотка по прокси', seeks), 100));
    const viaProxy = await measurePlayback('Воспроизведение 3 слоёв через прокси');
    rows.push(playbackRow('Пропуск кадров, 3 слоя, прокси', viaProxy, true));
    rows.push(target('Уход картинки от звука, максимум', viaProxy.clockErrorMs, 20));

    player.setUseProxy(false);
    rows.push(target('Перемотка по оригиналу, p95', await measureSeeks('Перемотка по оригиналу', Math.ceil(seeks / 2)), 400));
    rows.push(
      playbackRow('Пропуск кадров, 3 слоя, оригинал', await measurePlayback('Воспроизведение 3 слоёв в оригинале'), false),
    );

    step('Экспорт', 0);
    const to = Math.floor(secondsToTicks(exportSeconds) / frameDuration(scene.fps)) * frameDuration(scene.fps);
    const t0 = performance.now();
    const exported = await input.exportRange(0, to, (v) => step('Экспорт', v));
    capture = exported.capture === 'canvas' ? 'без копирования' : 'через чтение из памяти GPU';
    const speed = ticksToSeconds(to) / ((performance.now() - t0) / 1000);
    const tenMinutes = 10 / speed;
    rows.push({
      name: 'Экспорт 10 минут 1080p30, 3 слоя из оригинала',
      value: `${tenMinutes.toFixed(1)} мин (${speed.toFixed(speed < 1 ? 2 : 1)}×, ${exported.videoCodec} + ${exported.audioCodec ?? 'без звука'})`,
      target: 'до 5 мин',
      ok: tenMinutes <= 5,
    });

    const leaked = (await player.flush()) + exported.openFrames;
    rows.push({ name: 'Неосвобождённые кадры', value: String(leaked), target: '0', ok: leaked === 0 });
  } finally {
    player.setUseProxy(true);
    await player.pause().catch(() => {});
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const a = player.info?.adapter;
  const env: Record<string, string> = {
    Браузер: nav.userAgent,
    Видеокарта: [a?.vendor, a?.architecture, a?.description].filter(Boolean).join(' ') || 'браузер не сообщает',
    'Потоков CPU': String(nav.hardwareConcurrency),
    'Память по данным браузера, ГБ': String(nav.deviceMemory ?? 'не сообщает'),
    'Путь кадра в GPU': player.info?.path === 'external' ? 'без копирования' : 'с копированием',
    'Путь кадра в кодировщик': capture,
    'Изоляция для SharedArrayBuffer': globalThis.crossOriginIsolated ? 'есть' : 'нет',
    Файлы: input.media.join('; '),
    'Длительность замера': `${playSeconds.toFixed(0)} с`,
  };

  const mark = (ok: boolean | null) => (ok === null ? '·' : ok ? 'ДА ' : 'НЕТ');
  const text = [
    'Замер этапа 0',
    ...Object.entries(env).map(([k, v]) => `${k}: ${v}`),
    '',
    ...rows.map((r) => `${mark(r.ok)} ${r.name}: ${r.value} [цель: ${r.target}]`),
  ].join('\n');
  return { rows, env, text };
}
