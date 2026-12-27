import { apiErrorSchema, type ErrorCode } from '@editor/schema';
import type { z } from 'zod';

export type ClientErrorCode = ErrorCode | 'NETWORK';

export class ApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    readonly status: number,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(code);
  }
}

type Options<T extends z.ZodType> = { method?: string; body?: unknown; schema?: T; signal?: AbortSignal };

const JSON_TYPE = 'application/json';

const send = (path: string, o: Options<z.ZodType>) =>
  fetch(`/api/v1${path}`, {
    method: o.method ?? 'GET',
    headers: o.body === undefined ? undefined : { 'content-type': o.body instanceof Blob && o.body.type !== JSON_TYPE ? 'application/octet-stream' : JSON_TYPE },
    body: o.body === undefined ? undefined : o.body instanceof Blob ? o.body : JSON.stringify(o.body),
    signal: o.signal,
  }).catch((e: unknown) => {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError('NETWORK', 0);
  });

const REFRESHED_AT = 'refreshed-at';
const readRefreshedAt = () => {
  try {
    return Number(localStorage.getItem(REFRESHED_AT));
  } catch {
    return 0;
  }
};

/**
 * Обновить вход может только одна вкладка за раз. Остальные ждут замок и видят,
 * что cookie уже свежие. Иначе вторая вкладка предъявит старый токен, и сервер сочтёт это кражей.
 */
async function refresh(startedAt: number): Promise<boolean> {
  const run = async () => {
    if (readRefreshedAt() > startedAt) return true;
    const res = await send('/auth/refresh', { method: 'POST' });
    if (res.status >= 500) throw new ApiError('NETWORK', res.status);
    if (!res.ok) return false;
    try {
      localStorage.setItem(REFRESHED_AT, String(Date.now()));
    } catch {
      // без хранилища вкладки просто обновятся по очереди
    }
    return true;
  };
  return navigator.locks ? navigator.locks.request('auth-refresh', run) : run();
}

/** Файл целиком. */
export const apiBytes = async (path: string): Promise<ArrayBuffer> => (await call(path, {})).arrayBuffer();

export async function api<T extends z.ZodType = z.ZodVoid>(path: string, options: Options<T> = {}): Promise<z.output<T>> {
  const res = await call(path, options);
  if (!options.schema) return undefined as z.output<T>;
  return options.schema.parse(await res.json());
}

async function call(path: string, options: Options<z.ZodType>): Promise<Response> {
  const startedAt = Date.now();
  let res = await send(path, options);
  if (res.status === 401 && !path.startsWith('/auth/log') && (await refresh(startedAt))) res = await send(path, options);

  if (!res.ok) {
    const error = apiErrorSchema.safeParse(await res.json().catch(() => null));
    // Ответ не от api: его отдал прокси, пока сервер недоступен.
    if (!error.success) throw new ApiError(res.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'NETWORK', res.status);
    throw new ApiError(error.data.code, res.status, error.data.details, error.data.requestId);
  }
  return res;
}
