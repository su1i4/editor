import {
  assetSchema, createUploadResultSchema, partCount, partLength, signedPartsSchema, uploadStateSchema,
  type Asset, type UploadState,
} from '@editor/schema';
import { api, ApiError } from '@/shared/api/client';
import { fingerprint, sha256 } from '@/shared/lib/fingerprint';

const PARALLEL_PARTS = 6;
const PARALLEL_FILES = 6;
const MAX_FAILURES = 8;
const RETRY_MAX_MS = 30_000;

export type UploadProgress = { state: 'waiting' | 'hashing' | 'sending' | 'offline' | 'finishing'; sent: number; total: number };

/** Ограничивает, сколько работ идёт сразу. Общий на все файлы. */
class Slots {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) {
    this.free = n;
  }
  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.waiting.push(r));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}
const partSlots = new Slots(PARALLEL_PARTS);
const fileSlots = new Slots(PARALLEL_FILES);

/** Ссылка на часть протухла или часть уже не нужна: спрашиваем сервер заново. */
class Rejected extends Error {}

/** fetch не сообщает, сколько байт ушло, поэтому XHR. */
function put(url: string, body: Blob, signal: AbortSignal, onSent: (n: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    const abort = () => x.abort();
    x.open('PUT', url);
    x.timeout = 10 * 60_000;
    x.upload.onprogress = (e) => onSent(e.loaded);
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) resolve();
      else reject(x.status >= 500 || x.status === 429 ? new ApiError('NETWORK', x.status) : new Rejected(String(x.status)));
    };
    x.onerror = x.ontimeout = () => reject(new ApiError('NETWORK', 0));
    x.onabort = () => reject(signal.reason);
    x.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort);
    if (signal.aborted) return abort();
    x.send(body);
  });
}

/** Ждёт паузу, но просыпается сразу, как только вернулась сеть. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { clean(); resolve(); };
    const abort = () => { clean(); reject(signal.reason); };
    const timer = navigator.onLine ? setTimeout(done, ms) : undefined;
    const clean = () => {
      clearTimeout(timer);
      removeEventListener('online', done);
      signal.removeEventListener('abort', abort);
    };
    addEventListener('online', done);
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
  });
}

/** Повторяет, пока нет связи. Без сети ждём сколько угодно, а при живой сети сдаёмся после нескольких сбоев. */
async function patiently<T>(work: () => Promise<T>, signal: AbortSignal, onOffline: (v: boolean) => void): Promise<T> {
  for (let failures = 0; ; ) {
    try {
      const r = await work();
      onOffline(false);
      return r;
    } catch (e) {
      signal.throwIfAborted();
      const temporary = e instanceof Rejected || (e instanceof ApiError && ['NETWORK', 'RATE_LIMITED', 'STORAGE_UNAVAILABLE'].includes(e.code));
      if (!temporary) throw e;
      if (navigator.onLine && ++failures > MAX_FAILURES) throw e instanceof Rejected ? new ApiError('STORAGE_UNAVAILABLE', 0) : e;
      onOffline(true);
      await pause(Math.min(RETRY_MAX_MS, 500 * 2 ** failures) * (0.5 + Math.random() / 2), signal);
    }
  }
}

export type UploadOptions = {
  workspaceId: string;
  file: File;
  signal: AbortSignal;
  /** id известен до отправки первого байта: файл можно сразу класть в проект. */
  onAsset: (assetId: string, existing: Asset | null) => void;
  onProgress: (p: UploadProgress) => void;
};

export async function uploadFile(o: UploadOptions): Promise<Asset> {
  const { file, signal, workspaceId } = o;
  const base = `/workspaces/${workspaceId}/uploads`;
  const progress: UploadProgress = { state: 'waiting', sent: 0, total: file.size };
  const report = (patch: Partial<UploadProgress>) => o.onProgress(Object.assign(progress, patch));
  report({});

  return fileSlots.use(async () => {
    signal.throwIfAborted();
    let before: UploadProgress['state'] = 'hashing';
    const offline = (v: boolean) => {
      if (v && progress.state !== 'offline') { before = progress.state; report({ state: 'offline' }); }
      if (!v && progress.state === 'offline') report({ state: before });
    };
    report({ state: 'hashing' });

    const print = await fingerprint(file);
    const create = (hash?: string) =>
      patiently(
        () => api(base, { method: 'POST', body: { name: file.name, size: file.size, fingerprint: print, sha256: hash }, schema: createUploadResultSchema, signal }),
        signal, offline,
      );
    let created = await create();
    if (created.kind === 'confirm') created = await create(await sha256(file, signal));
    if (created.kind === 'duplicate') {
      o.onAsset(created.asset.id, created.asset);
      return created.asset;
    }
    if (created.kind !== 'upload') throw new Error('Сервер повторно просит хеш');

    const { upload } = created;
    o.onAsset(upload.assetId, null);
    const url = `${base}/${upload.assetId}`;
    report({ state: 'sending' });

    let state: UploadState = upload;
    for (let round = 0; ; round++) {
      await sendMissing(state, url);
      report({ state: 'finishing', sent: file.size });
      try {
        return await patiently(() => api(`${url}/complete`, { method: 'POST', schema: assetSchema, signal }), signal, offline);
      } catch (e) {
        // Хранилище не досчиталось частей: сверяемся и досылаем.
        if (!(e instanceof ApiError && e.code === 'UPLOAD_INCOMPLETE') || round >= 2) throw e;
        state = await patiently(() => api(url, { schema: uploadStateSchema, signal }), signal, offline);
        report({ state: 'sending' });
      }
    }

    async function sendMissing(s: UploadState, at: string): Promise<void> {
      const total = partCount(s.size, s.partSize);
      const have = new Set(s.uploaded);
      const live = new Map<number, number>();
      let ready = s.uploaded.reduce((n, p) => n + partLength(s.size, s.partSize, p), 0);
      const tell = () => report({ sent: ready + [...live.values()].reduce((a, b) => a + b, 0) });
      tell();

      // Одна неисправимая ошибка останавливает остальные части этого файла.
      const failed = new AbortController();
      const both = AbortSignal.any([signal, failed.signal]);
      const missing = Array.from({ length: total }, (_, i) => i + 1).filter((p) => !have.has(p));
      const lanes = Array.from({ length: Math.min(PARALLEL_PARTS, missing.length) }, async () => {
        for (let part = missing.shift(); part !== undefined; part = missing.shift()) {
          const n = part;
          const from = (n - 1) * s.partSize;
          const blob = file.slice(from, from + s.partSize);
          await patiently(
            () =>
              partSlots.use(async () => {
                const [signed] = await api(`${at}/parts`, { method: 'POST', body: { parts: [n] }, schema: signedPartsSchema, signal: both });
                await put(signed!.url, blob, both, (sent) => { live.set(n, sent); tell(); });
              }).finally(() => live.delete(n)),
            both, offline,
          );
          ready += blob.size;
          tell();
        }
      });
      try {
        await Promise.all(lanes);
      } catch (e) {
        failed.abort(e);
        await Promise.allSettled(lanes);
        throw e;
      }
    }
  });
}
