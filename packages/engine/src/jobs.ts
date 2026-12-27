import type { JobEvent, JobRequest, JobResult } from './protocol';

/** Каждая тяжёлая задача живёт в своём воркере и умирает вместе с ним, память возвращается сразу. */
export function runJob(
  request: JobRequest,
  onProgress?: (v: number) => void,
  signal?: AbortSignal,
  transfer: Transferable[] = [],
): Promise<JobResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./job.worker.ts', import.meta.url), { type: 'module' });
    const finish = (fn: () => void) => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
      fn();
    };
    const abort = () => finish(() => reject(new DOMException('Отменено', 'AbortError')));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort);
    worker.onerror = (e) => finish(() => reject(new Error(e.message || 'Воркер упал при запуске')));
    worker.onmessage = ({ data }: MessageEvent<JobEvent>) => {
      if (data.type === 'progress') onProgress?.(data.value);
      else if (data.type === 'loads') return;
      else if (data.type === 'error') finish(() => reject(new Error(data.message)));
      else finish(() => resolve(data));
    };
    worker.postMessage(request, transfer);
  });
}

export type Load = 'light' | 'medium' | 'heavy';
/** Граница по кадру 1080p. На 30 кадров в секунду отпущено 33 мс на всё сразу. */
export const loadOf = (ms: number): Load => (ms < 2 ? 'light' : ms < 8 ? 'medium' : 'heavy');

/** Замер эффектов на этом устройстве, миллисекунды на кадр 1080p. Чего не успели, того в ответе нет. */
export function measureEffects(forceCopy: boolean, signal: AbortSignal): Promise<Record<string, number>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./job.worker.ts', import.meta.url), { type: 'module' });
    const finish = (f: () => void) => { worker.terminate(); signal.removeEventListener('abort', abort); f(); };
    const abort = () => finish(() => reject(new DOMException('Отменено', 'AbortError')));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort);
    worker.onerror = (e) => finish(() => reject(new Error(e.message || 'Воркер упал при запуске')));
    worker.onmessage = ({ data }: MessageEvent<JobEvent>) => {
      if (data.type === 'loads') finish(() => resolve(data.ms));
      else if (data.type === 'error') finish(() => reject(new Error(data.message)));
    };
    worker.postMessage({ type: 'loads', forceCopy } satisfies JobRequest);
  });
}
