import type { ErrorCode } from '@editor/schema';

/** Ошибка с кодом из договора. Перевод текста делает клиент по коду. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly details?: unknown,
  ) {
    super(code);
  }
}

export const notFound = () => new AppError(404, 'NOT_FOUND');
export const forbidden = (code: ErrorCode = 'FORBIDDEN') => new AppError(403, code);
export const conflict = (code: ErrorCode, details?: unknown) => new AppError(409, code, details);
export const unauthorized = (code: ErrorCode = 'UNAUTHORIZED') => new AppError(401, code);

export const isUniqueViolation = (e: unknown): boolean =>
  (e as { driverError?: { code?: string } })?.driverError?.code === '23505';
