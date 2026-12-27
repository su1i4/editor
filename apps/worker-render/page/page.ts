import { frameToTick, parseCube } from '@editor/schema';
import { AudioMixer, compileSequence, ExportFailure, fontsOf, type FontBytes, FramePipeline, soundFiles, type Scene, type Luts, type SourceSpec } from '@editor/engine/render';
import type { Chunk, PageReply, PageTask } from '../src/contract';

let task: PageTask;
let scene: Scene;
let sources: Record<string, SourceSpec>;
let luts: Luts = {};
let fonts: FontBytes = {};

const send = async (path: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) => {
  const res = await fetch(path, { method: 'POST', body, headers });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
};

/** Последний начатый кадр: по нему видно, что рисовалось, когда всё упало. */
let at: { pipeline: FramePipeline; i: number; first: number } | null = null;
const where = () => (at ? { ...at.pipeline.report(at.i), frame: at.first + at.i } : undefined);

/** Ошибку возвращаем значением: через границу браузера исключение теряет код. */
let failedAt: ReturnType<typeof where>;
const guard = <A extends unknown[]>(f: (...a: A) => Promise<void>) => async (...a: A): Promise<PageReply> => {
  try {
    await f(...a);
    return { ok: true };
  } catch (e) {
    return { ok: false, where: failedAt ?? where(), error: { code: e instanceof ExportFailure ? e.code : 'RENDER_FAILED', message: e instanceof Error ? (e.stack ?? e.message) : String(e) } };
  }
};

const page = {
  open: guard(async () => {
    task = await (await fetch('/task')).json();
    scene = compileSequence(task.document, task.document.sequences[task.sequenceId]!, { captions: task.settings.captions });
    sources = Object.fromEntries(Object.entries(task.sources).map(([id, s]) => [id, { original: `${location.origin}/source/${id}`, proxy: null, image: s.image, ...(s.color ? { color: s.color } : {}) }]));
    luts = Object.fromEntries(await Promise.all(task.luts.map(async (id) => [id, parseCube(await (await fetch(`/lut/${id}`)).text())] as const)));
    // По одному: шрифтов бывает много, а отдаёт их одна программа.
    fonts = {};
    for (const key of fontsOf(scene)) {
      const res = await fetch(`/font/${encodeURIComponent(key)}`);
      if (res.ok) fonts[key] = await res.arrayBuffer();
      else if (res.status !== 404) throw new Error(`шрифт ${key}: ${await res.text()}`);
    }
  }),

  frames: guard(async ({ index, first, count }: Chunk) => {
    const s = task.settings;
    const pipeline = await FramePipeline.create({
      scene, sources, from: task.from + frameToTick(first, s.fps), count, width: s.width, height: s.height, fps: s.fps, fit: s.fit,
      alpha: s.alpha, forceCopy: false, allowProxy: false, readback: true, luts, fonts,
    });
    try {
      const { bgra, stride } = pipeline.renderer.pixelLayout;
      let sent: Promise<void> = Promise.resolve();
      for (let i = 0; i < count; i++) {
        at = { pipeline, i, first };
        await pipeline.render(i);
        const pixels = await pipeline.renderer.pixels();
        // Один кадр в пути: пока его пишут в FFmpeg, рисуется следующий.
        await sent;
        sent = send(`/frames/${index}`, pixels, { 'x-format': bgra ? 'bgra' : 'rgba', 'x-stride': String(stride) });
        sent.catch(() => {});
      }
      await sent;
      pipeline.check();
    } catch (e) {
      failedAt = where();
      throw e;
    } finally {
      at = null;
      await pipeline.dispose();
    }
  }),

  /** Весь звук за один проход, поэтому на стыках кусков картинки нет щелчков. */
  sound: guard(async () => {
    const mixer = new AudioMixer();
    try {
      mixer.setSources(await soundFiles(scene, sources));
      const step = 20 * 240_000;
      for (let t = task.from; t < task.to; t += step) {
        const end = Math.min(task.to, t + step);
        const n = Math.ceil((end - t) / 5);
        const mix = await mixer.render(scene, t, end);
        const count = scene.mix?.wide ? 6 : 2;
        const out = new Float32Array(n * count);
        if (mix) for (let c = 0; c < count; c++) { const x = mix.getChannelData(c); for (let i = 0; i < n; i++) out[i * count + c] = x[i]!; }
        await send('/sound', new Uint8Array(out.buffer));
      }
    } finally {
      mixer.dispose();
    }
  }),
};
export type Page = typeof page;
Object.assign(globalThis, { page });
