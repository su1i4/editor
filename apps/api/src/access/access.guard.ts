import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can } from '@editor/schema';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { AuthService } from '../auth/auth.service.js';
import { forbidden, notFound, unauthorized } from '../common/errors.js';
import { uuidParam } from '../common/input.js';
import { ProjectEntity, WorkspaceEntity, WorkspaceMemberEntity } from '../db/entities.js';
import { POLICY, type Policy } from './access.decorators.js';

/** Единственное место, где решается, пускать ли к объекту (ТЗ, раздел 24). */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly db: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const policy = this.reflector.getAllAndOverride<Policy | undefined>(POLICY, [ctx.getHandler(), ctx.getClass()]);
    if (!policy) throw new Error(`Маршрут ${ctx.getClass().name}.${ctx.getHandler().name} без политики доступа`);
    if (policy.kind === 'public') return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const auth = await this.auth.authenticate(req);
    if (!auth) throw unauthorized();
    req.auth = auth;
    if (policy.kind === 'user') return true;

    let workspaceId: string;
    if (policy.kind === 'project') {
      const project = await this.db.getRepository(ProjectEntity).findOneBy({ id: uuidParam(req.params.projectId) });
      if (!project) throw notFound();
      req.project = project;
      workspaceId = project.workspaceId;
    } else {
      workspaceId = uuidParam(req.params.workspaceId);
    }

    const [member, workspace] = await Promise.all([
      this.db.getRepository(WorkspaceMemberEntity).findOneBy({ workspaceId, userId: auth.user.id }),
      this.db.getRepository(WorkspaceEntity).findOneBy({ id: workspaceId }),
    ]);
    // Чужое и несуществующее отвечают одинаково.
    if (!member || !workspace) throw notFound();
    if (!can(member.role, policy.action)) throw forbidden();
    req.workspace = workspace;
    req.role = member.role;
    return true;
  }
}
