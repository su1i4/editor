import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ErrorCode } from '@editor/schema';
import type { Request, Response } from 'express';
import { AppError } from './errors.js';

const BY_STATUS: Record<number, ErrorCode> = {
  400: 'VALIDATION', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 413: 'PAYLOAD_TOO_LARGE', 429: 'RATE_LIMITED',
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(e: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<Request>();
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    let status = 500;
    let code: ErrorCode = 'INTERNAL';
    let details: unknown;
    if (e instanceof AppError) {
      ({ status, code, details } = e);
    } else {
      // Ошибки Nest и express.json несут статус, их текст наружу не отдаём.
      const s = e instanceof HttpException ? e.getStatus() : (e as { status?: unknown })?.status;
      if (typeof s === 'number' && BY_STATUS[s]) {
        status = s;
        code = BY_STATUS[s];
      } else if ((e as { $metadata?: unknown })?.$metadata) {
        // Так помечены ошибки S3: и отказ хранилища, и обрыв связи с ним.
        status = 503;
        code = 'STORAGE_UNAVAILABLE';
      }
    }
    if (status >= 500) this.log.error(`${req.requestId} ${req.method} ${req.path}`, (e as Error)?.stack ?? String(e));
    res.status(status).json({ code, message: code, details, requestId: req.requestId });
  }
}
