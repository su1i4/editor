import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { can, inviteSchema, memberRoleSchema, tokenSchema, workspaceNameSchema, type Role } from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentRole, CurrentWorkspace, InWorkspace, SignedIn } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { WorkspaceEntity } from '../db/entities.js';
import { WorkspacesService } from './workspaces.service.js';

@Controller()
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get('workspaces') @SignedIn()
  list(@Auth() { user }: AuthContext) {
    return this.workspaces.list(user.id);
  }

  @Post('workspaces') @SignedIn()
  create(@Auth() { user }: AuthContext, @Input(workspaceNameSchema) body: z.output<typeof workspaceNameSchema>) {
    return this.workspaces.create(user.id, body.name);
  }

  @Patch('workspaces/:workspaceId') @InWorkspace('manage') @HttpCode(204)
  rename(@CurrentWorkspace() w: WorkspaceEntity, @Input(workspaceNameSchema) body: z.output<typeof workspaceNameSchema>) {
    return this.workspaces.rename(w.id, body.name);
  }

  @Delete('workspaces/:workspaceId') @InWorkspace('own') @HttpCode(204)
  remove(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.workspaces.remove(w);
  }

  @Get('workspaces/:workspaceId/members') @InWorkspace('read')
  members(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.workspaces.members(w.id);
  }

  @Patch('workspaces/:workspaceId/members/:userId') @InWorkspace('manage') @HttpCode(204)
  setRole(@CurrentWorkspace() w: WorkspaceEntity, @Id('userId') userId: string, @Input(memberRoleSchema) body: z.output<typeof memberRoleSchema>) {
    return this.workspaces.setRole(w.id, userId, body.role);
  }

  @Delete('workspaces/:workspaceId/members/:userId') @InWorkspace('read') @HttpCode(204)
  removeMember(@CurrentWorkspace() w: WorkspaceEntity, @Id('userId') userId: string, @Auth() { user }: AuthContext, @CurrentRole() role: Role) {
    return this.workspaces.removeMember(w.id, userId, { id: user.id, manages: can(role, 'manage') });
  }

  @Get('workspaces/:workspaceId/invitations') @InWorkspace('manage')
  invitations(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.workspaces.invitations(w.id);
  }

  @Post('workspaces/:workspaceId/invitations') @InWorkspace('manage')
  invite(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(inviteSchema) body: z.output<typeof inviteSchema>) {
    return this.workspaces.invite(w, user, body.email, body.role);
  }

  @Delete('workspaces/:workspaceId/invitations/:invitationId') @InWorkspace('manage') @HttpCode(204)
  cancel(@CurrentWorkspace() w: WorkspaceEntity, @Id('invitationId') id: string) {
    return this.workspaces.cancelInvitation(w.id, id);
  }

  @Post('invitations/accept') @SignedIn() @HttpCode(200)
  accept(@Auth() { user }: AuthContext, @Input(tokenSchema) body: z.output<typeof tokenSchema>) {
    return this.workspaces.accept(user, body.token);
  }
}
