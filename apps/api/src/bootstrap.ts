import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MAX_FONT_BYTES } from '@editor/schema';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { config } from './config.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: config.NODE_ENV === 'test' ? ['error', 'warn'] : undefined,
    abortOnError: false,
  });
  app.set('trust proxy', config.TRUST_PROXY);
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  app.use((req: Request, res: Response, next: NextFunction) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(helmet());
  /** CSRF: cookie браузер приложит сам, а Origin подделать страница не может. */
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (SAFE.has(req.method) || req.get('origin') === config.WEB_ORIGIN) return next();
    res.status(403).json({ code: 'BAD_ORIGIN', message: 'BAD_ORIGIN', requestId: req.requestId });
  });
  app.use(cookieParser());
  // Документ на 5000 клипов большой, остальным запросам хватает мегабайта.
  app.use('/api/v1/projects/:projectId/document', express.json({ limit: '25mb' }));
  app.use('/api/v1/workspaces/:workspaceId/luts', express.json({ limit: '10mb' }));
  app.use('/api/v1/workspaces/:workspaceId/fonts', express.raw({ type: 'application/octet-stream', limit: MAX_FONT_BYTES }));
  app.use(express.json({ limit: '1mb' }));
  return app;
}
