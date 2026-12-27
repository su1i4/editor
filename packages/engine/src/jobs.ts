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
      else if (data.type === 'error') finish(() => reject(new Error(data.message)));
      else finish(() => resolve(data));
    };
    worker.postMessage(request, transfer);
  });
}
