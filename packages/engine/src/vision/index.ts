import type { VisionError, VisionEvent, VisionRequest } from './protocol';

export * from './protocol';
export { thin } from './keys';
export { steadyPath, steadyPlane } from './steady';

export class VisionProblem extends Error {
  constructor(readonly code: VisionError, message: string) { super(message); this.name = 'VisionProblem'; }
}
type Result<T extends VisionRequest['type']> = Extract<VisionEvent, { type: { track: 'tracked'; points: 'pointed'; camera: 'camera'; faces: 'faces'; person: 'person' }[T] }>;

/** Разбор ролика в отдельном потоке: интерфейс не ждёт. Поток умирает вместе с задачей и отдаёт память. */
export function runVision<R extends VisionRequest>(request: R, on: { progress?: (done: number, total: number) => void; step?: (e: Extract<VisionEvent, { type: 'step' }>) => void } = {}, signal?: AbortSignal): Promise<Result<R['type']>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
    const finish = (f: () => void) => { worker.terminate(); signal?.removeEventListener('abort', abort); f(); };
    const abort = () => finish(() => reject(new DOMException('Отменено', 'AbortError')));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort);
    worker.onerror = (e) => finish(() => reject(new VisionProblem('FAILED', e.message || 'Поток не запустился')));
    worker.onmessage = ({ data }: MessageEvent<VisionEvent>) => {
      if (data.type === 'progress') on.progress?.(data.done, data.total);
      else if (data.type === 'step') on.step?.(data);
      else if (data.type === 'error') finish(() => reject(new VisionProblem(data.code, data.message)));
      else finish(() => resolve(data as Result<R['type']>));
    };
    worker.postMessage(request);
  });
}
