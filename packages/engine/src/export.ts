/// <reference path="./files.d.ts" />
import type { Span } from './dsp/listen.ts';
import { EXPORT_FORMATS, type ExportError, type ResolvedExport, type Tick } from '@editor/schema';
import { AudioMixer } from './audio';
import { ExportFailure } from './frames';
import { LoudnessMeter } from './loudness';
import type { Luts, SourceSpec } from './protocol';
import { audioOf, impulsesOfScene, sourceOfSpan, type Scene } from './scene';
import type { FontBytes } from './text';
import { inputFrom, type MediaLocation } from './source';

export { ExportFailure };

export type ExportRequest = {
  type: 'export';
  scene: Scene;
  sources: Record<string, SourceSpec>;
  from: Tick;
  to: Tick;
  settings: ResolvedExport;
  forceCopy: boolean;
  allowProxy: boolean;
  luts?: Luts;
  fonts?: FontBytes;
  /** Имя временного файла на диске браузера. */
  fileName: string;
};
export type ExportMessage =
  | ExportRequest
  | { type: 'measure'; scene: Scene; sources: Record<string, SourceSpec>; from: Tick; to: Tick; luts?: Luts; fonts?: FontBytes; forceCopy: boolean }
  | { type: 'sound'; channels: Float32Array<ArrayBuffer>[] | null }
  | { type: 'urls'; urls: string[] };
export type ExportEvent =
  | { type: 'progress'; value: number }
  | { type: 'sound'; from: Tick; to: Tick }
  | { type: 'done'; file: Blob; capture: 'canvas' | 'readback' | null; frames: number; openFrames: number; /** Куда ушло время, мс. */ timings?: Record<string, number> }
  | { type: 'measured'; worst: number; worstAt: Tick; hot: Place[]; dark: Place[]; frozen: Place[] }
  | { type: 'error'; code: ExportError; message: string };
export type ExportResult = Extract<ExportEvent, { type: 'done' }>;

export class ExportProblem extends Error {
  constructor(readonly code: ExportError, message: string) {
    super(message);
    this.name = 'ExportError';
  }
}

const channelsOf = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));

type Hooks = { onProgress?: (v: number) => void; signal?: AbortSignal };

/**
 * Откуда брать звук: из оригинала, а если браузер его не понимает, то из прокси.
 * Пропавший звук не ошибка только в предпросмотре: ролик без музыки никому не нужен.
 */
export async function soundFiles(scene: Scene, sources: Record<string, SourceSpec>, strict = true): Promise<Record<string, MediaLocation | null>> {
  const clips = audioOf(scene).filter((c) => c.gain > 0);
  const names = new Set(clips.map(sourceOfSpan));
  // Импульс комнаты мог пропасть: ролик без него выйдет, просто без этого эха.
  const rooms = new Set(impulsesOfScene(scene).filter((id) => !names.has(id)));
  const look = async (at: MediaLocation): Promise<'ok' | 'silent' | 'bad'> => {
    const input = inputFrom(at);
    try {
      const track = await input.getPrimaryAudioTrack();
      return !track ? 'silent' : (await track.canDecode()) ? 'ok' : 'bad';
    } catch {
      return 'bad';
    } finally {
      input.dispose();
    }
  };
  const out: Record<string, MediaLocation | null> = {};
  await Promise.all([...names, ...rooms].map(async (id) => {
    const need = strict && names.has(id);
    const { original = null, proxy = null } = sources[id] ?? {};
    if (!original && !proxy) {
      if (need) throw new ExportFailure('MEDIA_MISSING', id);
      return;
    }
    let bad = false;
    for (const at of [original, proxy]) {
      const found = at && (await look(at));
      if (found === 'ok') return void (out[id] = at);
      bad ||= found === 'bad';
    }
    if (bad && need) throw new ExportFailure('MEDIA_UNREADABLE', id);
  }));
  return out;
}

type Running<T> = { done: Promise<T>; refresh: (sources: Record<string, SourceSpec>) => void };

function start<T extends ExportEvent>(request: ExportMessage, mixer: AudioMixer | null, scene: Scene, o: Hooks): Running<T> {
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
  const done = new Promise<T>((resolve, reject) => {
    const finish = (f: () => void) => {
      worker.terminate();
      mixer?.dispose();
      o.signal?.removeEventListener('abort', abort);
      f();
    };
    const fail = (e: unknown) => finish(() => reject(e));
    const abort = () => fail(new DOMException('Отменено', 'AbortError'));
    if (o.signal?.aborted) return abort();
    o.signal?.addEventListener('abort', abort);
    worker.onerror = (e) => fail(new ExportProblem('RENDER_FAILED', e.message || 'Воркер упал при запуске'));
    worker.onmessage = ({ data }: MessageEvent<ExportEvent>) => {
      if (data.type === 'progress') o.onProgress?.(data.value);
      else if (data.type === 'error') fail(new ExportProblem(data.code, data.message));
      else if (data.type === 'sound') {
        mixer!.render(scene, data.from, data.to).then((mix) => {
          const channels = mix && channelsOf(mix).map((c) => c.slice());
          worker.postMessage({ type: 'sound', channels } satisfies ExportMessage, channels ? channels.map((c) => c.buffer) : []);
        }, (e: unknown) => fail(new ExportProblem('MEDIA_UNREADABLE', String(e))));
      } else finish(() => resolve(data as T));
    };
    worker.postMessage(request);
  });
  return {
    done,
    refresh: (sources) => worker.postMessage({ type: 'urls', urls: urlsOf(sources) } satisfies ExportMessage),
  };
}

const urlsOf = (sources: Record<string, SourceSpec>) =>
  Object.values(sources).flatMap((s) => [s.original, s.proxy]).filter((u): u is string => typeof u === 'string');

/** Экспорт в этом браузере. Идёт в воркере и не мешает монтажу. */
export function startExport(request: Omit<ExportRequest, 'type'>, o: Hooks = {}): Running<ExportResult> {
  const mixer = new AudioMixer();
  const { settings } = request;
  const wanted = EXPORT_FORMATS[settings.format].kind === 'audio' || (EXPORT_FORMATS[settings.format].kind === 'video' && settings.sound);
  const ready = (wanted ? soundFiles(request.scene, request.sources) : Promise.resolve({})).then((files) => mixer.setSources(files));
  let running: Running<ExportResult> | null = null;
  return {
    done: ready.then(
      () => (running = start<ExportResult>({ type: 'export', ...request }, mixer, request.scene, o)).done,
      (e: unknown) => {
        mixer.dispose();
        throw e instanceof ExportFailure ? new ExportProblem(e.code, e.message) : e;
      },
    ),
    refresh: (s) => running?.refresh(s),
  };
}

type Place = { from: Tick; to: Tick };
/** worst: какая доля самого пересвеченного кадра белая. hot, dark, frozen: где пересвет, чёрный и замерший кадр. */
export type Measured = { worst: number; worstAt: Tick; hot: Place[]; dark: Place[]; frozen: Place[]; lufs: number | null; peakDb: number };
/** Пересвет и громкость до экспорта. Звук считается весь, картинка по нескольким кадрам. */
export async function measureScene(a: { scene: Scene; sources: Record<string, SourceSpec>; from: Tick; to: Tick; luts?: Luts; fonts?: FontBytes; forceCopy: boolean }, o: Hooks = {}): Promise<Measured> {
  const picture = a.scene.layers.length
    ? start<Extract<ExportEvent, { type: 'measured' }>>({ type: 'measure', ...a }, null, a.scene, { signal: o.signal }).done
    : Promise.resolve({ worst: 0, worstAt: a.from, hot: [], dark: [], frozen: [] });
  const mixer = new AudioMixer();
  const meter = new LoudnessMeter();
  try {
    mixer.setSources(await soundFiles(a.scene, a.sources, false));
    const step = 10 * 240_000;
    for (let t = a.from; t < a.to; t += step) {
      o.signal?.throwIfAborted();
      const mix = await mixer.render(a.scene, t, Math.min(a.to, t + step));
      const n = Math.ceil((Math.min(a.to, t + step) - t) / 5);
      meter.push(mix ? channelsOf(mix) : [new Float32Array(n), new Float32Array(n)]);
      o.onProgress?.((t - a.from) / (a.to - a.from));
    }
  } catch (e) {
    picture.catch(() => {});
    throw e;
  } finally {
    mixer.dispose();
  }
  const p = await picture;
  return { worst: p.worst, worstAt: p.worstAt, hot: p.hot, dark: p.dark, frozen: p.frozen, lufs: meter.integrated, peakDb: meter.peakDb };
}

/** CH-09. Насколько речь громче музыки там, где говорят. Меряем то, что слышно, вместе с ручками и ключами. */
export async function measureBalance(scene: Scene, speech: readonly string[], music: readonly string[], sources: Record<string, SourceSpec>, o: Hooks = {}): Promise<(Place & { itemId: string; db: number })[]> {
  const clips = audioOf(scene);
  const [talk, songs] = [clips.filter((c) => speech.includes(c.id)), clips.filter((c) => music.includes(c.id))];
  if (!talk.length || !songs.length) return [];
  const mixers = [new AudioMixer(), new AudioMixer()];
  const files = await soundFiles({ ...scene, layers: [], audio: [...talk, ...songs] }, sources, false);
  mixers.forEach((m) => m.setSources(files));
  const parts = [talk, songs].map((audio): Scene => ({ ...scene, layers: [], audio }));
  const [WINDOW, STEP] = [48_000, 10 * 240_000];
  const out: (Place & { itemId: string; db: number })[] = [];
  const power = (mix: AudioBuffer | null, at: number) => { let s = 0; for (const x of mix ? channelsOf(mix) : []) for (let i = at; i < Math.min(x.length, at + WINDOW); i++) s += x[i]! ** 2; return 10 * Math.log10(s / WINDOW + 1e-12); };
  try {
    for (const song of songs) {
      for (let t = song.start; t < song.start + song.duration; t += STEP) {
        o.signal?.throwIfAborted();
        const end = Math.min(song.start + song.duration, t + STEP);
        const [voice, tune] = await Promise.all(parts.map((p, i) => mixers[i]!.render(p, t, end)));
        for (let at = 0; at < (end - t) / 5; at += WINDOW) {
          const [v, m] = [power(voice!, at), power(tune!, at)];
          // Паузы и тихая музыка не в счёт.
          if (v < -45 || m < -60 || v - m >= 12) continue;
          const from = t + at * 5;
          const last = out.at(-1);
          if (last?.itemId === song.id && last.to === from) { last.to = from + WINDOW * 5; last.db = Math.min(last.db, v - m); } else out.push({ from, to: from + WINDOW * 5, itemId: song.id, db: v - m });
        }
        o.onProgress?.((t - song.start) / song.duration);
      }
    }
    return out;
  } finally {
    mixers.forEach((m) => m.dispose());
  }
}

/** Громкость каждого клипа отдельно, вместе с его эффектами, но без затуханий. Для нормализации (AU-01). */
export async function measureClips(scene: Scene, ids: readonly string[], sources: Record<string, SourceSpec>): Promise<{ id: string; lufs: number | null; peakDb: number }[]> {
  const mixer = new AudioMixer();
  const out: { id: string; lufs: number | null; peakDb: number }[] = [];
  try {
    for (const c of audioOf(scene).filter((x) => ids.includes(x.id))) {
      const { cross: _cross, pad: _pad, ...rest } = c;
      const { mix: _strips, ...bare } = scene;
      const one: Scene = { ...bare, layers: [], audio: [{ ...rest, fadeIn: 0, fadeOut: 0 }] };
      mixer.setSources(await soundFiles(one, sources, false));
      const meter = new LoudnessMeter();
      const step = 10 * 240_000;
      for (let t = c.start; t < c.start + c.duration; t += step) {
        const mix = await mixer.render(one, t, Math.min(c.start + c.duration, t + step));
        if (mix) meter.push(channelsOf(mix));
      }
      out.push({ id: c.id, lufs: meter.integrated, peakDb: meter.peakDb });
    }
    return out;
  } finally {
    mixer.dispose();
  }
}

type Heard = { type: 'speech'; spans: Span[] } | { type: 'beats'; tempo: number; at: number[] };
/**
 * Слушает клипы так, как они звучат, но до ручек громкости: приглушение и повторный поиск не зависят от прошлой правки.
 * Места возвращает в тиках секвенции.
 */
export async function listenClips(scene: Scene, ids: readonly string[], sources: Record<string, SourceSpec>, what: 'speech' | 'beats', o: { signal?: AbortSignal; onProgress?: (v: number) => void } = {}): Promise<{ from: Tick; to: Tick; tempo: number }[]> {
  const clips = audioOf(scene).filter((x) => ids.includes(x.id));
  const total = clips.reduce((s, c) => s + c.duration, 0);
  const out: { from: Tick; to: Tick; tempo: number }[] = [];
  const mixer = new AudioMixer();
  const worker = new Worker(new URL('./listen.worker.ts', import.meta.url), { type: 'module' });
  const ask = (x: Float32Array) => new Promise<Heard>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Heard>) => resolve(data);
    worker.onerror = (e) => reject(new Error(e.message || 'Разбор звука не запустился'));
    worker.postMessage({ type: what, x }, [x.buffer]);
  });
  let done = 0;
  try {
    for (const c of clips) {
      const { cross: _cross, pad: _pad, ...rest } = c;
      const { mix: _strips, ...bare } = scene;
      const { gain: _keys, ...work } = c.work ?? { effects: [], pan: { value: 0 } };
      const one: Scene = { ...bare, layers: [], audio: [{ ...rest, gain: 1, fadeIn: 0, fadeOut: 0, ...(c.work ? { work } : {}) }] };
      mixer.setSources(await soundFiles(one, sources, false));
      // Речь разбираем участками по пять минут, музыке нужен ритм целиком: первые двадцать минут.
      const part = (what === 'speech' ? 300 : 1200) * 240_000;
      for (let a = c.start; a < c.start + c.duration && (what === 'speech' || a === c.start); a += part) {
        const end = Math.min(c.start + c.duration, a + part);
        const mono = new Float32Array(Math.floor((end - a) / 5));
        for (let t = a; t < end; t += 10 * 240_000) {
          o.signal?.throwIfAborted();
          const mix = await mixer.render(one, t, Math.min(end, t + 10 * 240_000));
          const [l, r] = mix ? [mix.getChannelData(0), mix.getChannelData(1)] : [];
          if (l && r) for (let i = 0, at = Math.round((t - a) / 5); i < l.length && at + i < mono.length; i++) mono[at + i] = (l[i]! + r[i]!) / 2;
          o.onProgress?.((done += Math.min(end - t, 10 * 240_000)) / total);
        }
        const got = await ask(mono);
        o.signal?.throwIfAborted();
        if (got.type === 'speech') out.push(...got.spans.map((x) => ({ from: a + x.from * 5, to: a + x.to * 5, tempo: 0 })));
        else out.push(...got.at.map((x) => ({ from: a + x * 5, to: a + x * 5, tempo: got.tempo })));
      }
    }
    return out.sort((a, b) => a.from - b.from);
  } finally {
    worker.terminate();
    mixer.dispose();
  }
}

/** Убирает файлы прошлых сеансов. Сегодняшние могут скачиваться в соседней вкладке. */
export async function clearOldExports(): Promise<void> {
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports');
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'file' && Date.now() - (await (h as FileSystemFileHandle).getFile()).lastModified > 24 * 3600_000) await dir.removeEntry(name);
    }
  } catch {
    // папки ещё нет или она занята
  }
}
export async function dropExport(name: string): Promise<void> {
  await navigator.storage.getDirectory().then((d) => d.getDirectoryHandle('exports')).then((d) => d.removeEntry(name)).catch(() => {});
}
