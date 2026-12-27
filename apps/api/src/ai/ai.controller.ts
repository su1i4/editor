import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { createAiJobSchema, giveConsentSchema } from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentProject, CurrentWorkspace, InProject, InWorkspace } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { ProjectEntity, WorkspaceEntity } from '../db/entities.js';
import { AiService } from './ai.service.js';

@Controller()
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** Что умеет сервис речи, какие задачи идут и какие расшифровки уже есть у файлов проекта. */
  @Get('projects/:projectId/ai/speech') @InProject('read')
  speech(@CurrentProject() p: ProjectEntity) {
    return this.ai.speech(p.id);
  }

  @Post('projects/:projectId/ai/jobs') @InProject('edit')
  create(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(createAiJobSchema) body: z.output<typeof createAiJobSchema>) {
    return this.ai.create(p, user.id, body);
  }

  @Get('projects/:projectId/ai/jobs/:jobId') @InProject('read')
  job(@CurrentProject() p: ProjectEntity, @Id('jobId') id: string) {
    return this.ai.job(p.id, id);
  }

  @Post('projects/:projectId/ai/jobs/:jobId/cancel') @InProject('edit') @HttpCode(200)
  cancel(@CurrentProject() p: ProjectEntity, @Id('jobId') id: string) {
    return this.ai.cancel(p.id, id);
  }

  /** Свои разрешения: каждый решает за себя. */
  @Get('workspaces/:workspaceId/ai/consents') @InWorkspace('read')
  consents(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext) {
    return this.ai.consents(w.id, user.id);
  }

  @Post('workspaces/:workspaceId/ai/consents') @InWorkspace('edit')
  give(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(giveConsentSchema) body: z.output<typeof giveConsentSchema>) {
    return this.ai.give(w.id, user.id, body);
  }

  @Delete('workspaces/:workspaceId/ai/consents/:consentId') @InWorkspace('read') @HttpCode(204)
  revoke(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Id('consentId') id: string) {
    return this.ai.revoke(w.id, user.id, id);
  }
}
