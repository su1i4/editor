import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Action } from '@editor/schema';
import type { Request } from 'express';

export const POLICY = 'access-policy';
export type Policy =
  | { kind: 'public' }
  | { kind: 'user' }
  | { kind: 'workspace'; action: Action }
  | { kind: 'project'; action: Action };

/** У каждого маршрута обязана быть одна из этих пометок, иначе он закрыт для всех. */
export const Public = () => SetMetadata(POLICY, { kind: 'public' } satisfies Policy);
export const SignedIn = () => SetMetadata(POLICY, { kind: 'user' } satisfies Policy);
/** Ждёт :workspaceId в адресе. */
export const InWorkspace = (action: Action) => SetMetadata(POLICY, { kind: 'workspace', action } satisfies Policy);
/** Ждёт :projectId в адресе. */
export const InProject = (action: Action) => SetMetadata(POLICY, { kind: 'project', action } satisfies Policy);

const from = <T>(pick: (r: Request) => T | undefined) =>
  createParamDecorator((_: unknown, ctx: ExecutionContext) => {
    const value = pick(ctx.switchToHttp().getRequest<Request>());
    if (value === undefined) throw new Error('Политика маршрута не загрузила нужный объект');
    return value;
  });

export const Auth = from((r) => r.auth);
export const CurrentWorkspace = from((r) => r.workspace);
export const CurrentProject = from((r) => r.project);
export const CurrentRole = from((r) => r.role);
