const CHUNK = 1024 * 1024;

const toHex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** Размер и три куска файла: считается мгновенно даже для сотен гигабайт. */
export async function fingerprint(file: Blob): Promise<string> {
  const middle = Math.max(0, Math.floor(file.size / 2) - CHUNK / 2);
  const parts = await Promise.all(
    [0, middle, Math.max(0, file.size - CHUNK)].map((at) => file.slice(at, at + CHUNK).arrayBuffer()),
  );
  return toHex(await crypto.subtle.digest('SHA-256', await new Blob([String(file.size), ...parts]).arrayBuffer()));
}

/** Полный хеш в отдельном потоке. Нужен редко: только если такой отпечаток уже есть на сервере. */
export function sha256(file: Blob, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./hash.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { stop(); reject(signal.reason); };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort);
    worker.onerror = (e) => { stop(); reject(new Error(e.message)); };
    worker.onmessage = ({ data }: MessageEvent<{ hash?: string; error?: string }>) => {
      stop();
      if (data.hash) resolve(data.hash);
      else reject(new Error(data.error));
    };
    worker.postMessage(file);
  });
}
