import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export class ToolError extends Error {}

export type Running = { stdin: Writable; done: Promise<string> };

/** Запускает FFmpeg или ffprobe. Ключи хранилища и базы ему не видны. */
export function start(tool: string, args: string[], signal: AbortSignal): Running {
  signal.throwIfAborted();
  const child: ChildProcessByStdio<Writable, Readable, Readable> = spawn(tool, args, {
    stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
  child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr = (stderr + s).slice(-8000)));
  // Если программа упала, ошибку скажет код завершения, а не оборванная труба.
  child.stdin.on('error', () => {});
  const kill = () => child.kill('SIGKILL');
  signal.addEventListener('abort', kill, { once: true });
  const done = new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (code === 0) resolve(stdout);
      else reject(new ToolError(`${tool} завершился с кодом ${code}: ${stderr.slice(-1500)}`));
    });
  });
  done.catch(() => {});
  return { stdin: child.stdin, done };
}

export async function run(tool: string, args: string[], signal: AbortSignal): Promise<string> {
  const p = start(tool, args, signal);
  p.stdin.end();
  return p.done;
}

export const write = (stream: Writable, data: Buffer, running: Running): Promise<unknown> =>
  stream.write(data) ? Promise.resolve() : Promise.race([new Promise((r) => stream.once('drain', r)), running.done]);
