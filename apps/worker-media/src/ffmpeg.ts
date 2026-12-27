import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

/**
 * Только эти форматы. Без списка FFmpeg узнаёт и плейлисты (HLS, concat), а они заставляют его
 * читать чужие файлы и адреса. Протокол тоже один: file.
 */
const FORMATS = [
  'mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'avi', 'mxf', 'mpegts', 'mpeg', 'asf', 'flv',
  'mp3', 'wav', 'w64', 'flac', 'ogg', 'aac', 'aiff', 'ac3', 'eac3',
  'gif', 'jpeg_pipe', 'png_pipe', 'webp_pipe', 'tiff_pipe', 'bmp_pipe',
].join(',');

export const input = (path: string): string[] => [
  '-protocol_whitelist', 'file', '-format_whitelist', FORMATS, '-i', `file:${path}`,
];

export class ToolError extends Error {
  constructor(tool: string, readonly exitCode: number | null, readonly stderr: string) {
    super(`${tool} завершился с кодом ${exitCode}: ${stderr.slice(-600)}`);
  }
}
export class TimeoutError extends Error {}

type Options = {
  signal: AbortSignal;
  timeoutMs: number;
  /** Читает stdout, например сырой звук. Без него вывод собирается в строку. */
  consume?: (stdout: Readable) => Promise<void>;
};

export async function run(tool: string, args: string[], o: Options): Promise<string> {
  o.signal.throwIfAborted();
  const child = spawn(tool, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Программе, которая разбирает чужие файлы, незачем видеть ключи хранилища и базы.
    env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' },
  });
  let timedOut = false;
  const kill = () => child.kill('SIGKILL');
  const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
  o.signal.addEventListener('abort', kill, { once: true });

  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr = (stderr + s).slice(-8000); });
  let stdout = '';
  const reading = o.consume
    ? o.consume(child.stdout)
    : (async () => { for await (const s of child.stdout.setEncoding('utf8')) stdout += s; })();

  try {
    const [code] = await Promise.all([
      new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      }),
      reading,
    ]);
    o.signal.throwIfAborted();
    if (timedOut) throw new TimeoutError(`${tool} не уложился в ${Math.round(o.timeoutMs / 1000)} с`);
    if (code !== 0) throw new ToolError(tool, code, stderr);
    return stdout;
  } finally {
    kill();
    clearTimeout(timer);
    o.signal.removeEventListener('abort', kill);
  }
}

/** FFmpeg с прогрессом в секундах готового материала. */
export function ffmpeg(args: string[], o: Omit<Options, 'consume'>, onSeconds?: (s: number) => void): Promise<string> {
  return run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', ...args], {
    ...o,
    consume: async (out) => {
      for await (const chunk of out.setEncoding('utf8')) {
        const us = [...(chunk as string).matchAll(/out_time_us=(\d+)/g)].at(-1)?.[1];
        if (us) onSeconds?.(Number(us) / 1e6);
      }
    },
  });
}
