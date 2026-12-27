import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError, notFound } from './errors.js';

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new AppError(400, 'VALIDATION', {
    fields: [...new Set(r.error.issues.map((i) => i.path.join('.')))],
  });
}

const request = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Request>();

// Схему нельзя передать декоратору напрямую: у неё есть метод transform, и Nest считает её pipe.
export const Input = (schema: z.ZodType) =>
  createParamDecorator((_: unknown, ctx: ExecutionContext) => parse(schema, request(ctx).body ?? {}))();
export const QueryInput = (schema: z.ZodType) =>
  createParamDecorator((_: unknown, ctx: ExecutionContext) => parse(schema, request(ctx).query))();

/** Кривой id в адресе: такого объекта нет, а не ошибка базы. */
export const Id = createParamDecorator((name: string, ctx: ExecutionContext) => uuidParam(request(ctx).params[name]));

export function uuidParam(value: unknown): string {
  const r = z.uuid().safeParse(value);
  if (!r.success) throw notFound();
  return r.data;
}
