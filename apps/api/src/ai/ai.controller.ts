import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  acceptSchema, addMemorySchema, aiSettingsSchema, answerSchema, createAiJobSchema, createRunSchema, giveConsentSchema, prepareSchema, searchSchema, setAiModeSchema, type Role,
} from '@editor/schema';
import { z } from 'zod';
import { Auth, CurrentProject, CurrentRole, CurrentWorkspace, InProject, InWorkspace } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { ProjectEntity, WorkspaceEntity } from '../db/entities.js';
import { AiService } from './ai.service.js';
import { AssistantService } from './assistant.service.js';
import { MaterialService } from './material.service.js';

const resumeSchema = z.object({ baseVersion: z.int().min(1) });

@Controller()
export class AiController {
  constructor(private readonly ai: AiService, private readonly assistant: AssistantService, private readonly material: MaterialService) {}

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
  async revoke(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Id('consentId') id: string) {
    const scope = await this.ai.revoke(w.id, user.id, id);
    if (scope === 'material') await this.assistant.stop('workspace_id = $1 AND created_by = $2', [w.id, user.id]);
    await this.material.revoked(w.id, scope);
  }

  // ---------- настройки пространства и правила ----------

  @Get('workspaces/:workspaceId/ai/settings') @InWorkspace('read')
  settings(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.assistant.settings(w.id);
  }
  @Put('workspaces/:workspaceId/ai/settings') @InWorkspace('own')
  saveSettings(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(aiSettingsSchema) body: z.output<typeof aiSettingsSchema>) {
    return this.assistant.saveSettings(w.id, user.id, body);
  }
  @Get('workspaces/:workspaceId/ai/memory') @InWorkspace('read')
  memory(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext) {
    return this.assistant.memory(w.id, user.id);
  }
  @Post('workspaces/:workspaceId/ai/memory') @InWorkspace('edit')
  remember(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @CurrentRole() role: Role, @Input(addMemorySchema) body: z.output<typeof addMemorySchema>) {
    return this.assistant.remember(w.id, user.id, role, body);
  }
  @Delete('workspaces/:workspaceId/ai/memory/:memoryId') @InWorkspace('edit') @HttpCode(204)
  forget(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @CurrentRole() role: Role, @Id('memoryId') id: string) {
    return this.assistant.forget(w.id, user.id, role, id);
  }

  // ---------- режим, материал, поиск ----------

  @Get('projects/:projectId/ai') @InProject('read')
  state(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext) {
    return this.assistant.state(p, user.id);
  }
  @Put('projects/:projectId/ai') @InProject('edit')
  setMode(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(setAiModeSchema) body: z.output<typeof setAiModeSchema>) {
    return this.assistant.setMode(p, user.id, body);
  }
  @Get('projects/:projectId/ai/material') @InProject('read')
  materialState(@CurrentProject() p: ProjectEntity) {
    return this.material.state(p);
  }
  @Post('projects/:projectId/ai/material') @InProject('edit') @HttpCode(200)
  prepare(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(prepareSchema) body: z.output<typeof prepareSchema>) {
    return this.material.prepare(p, user.id, body);
  }
  @Get('projects/:projectId/ai/shots') @InProject('read')
  shots(@CurrentProject() p: ProjectEntity) {
    return this.material.shots(p);
  }
  @Post('projects/:projectId/ai/search') @InProject('read') @HttpCode(200)
  search(@CurrentProject() p: ProjectEntity, @Input(searchSchema) body: z.output<typeof searchSchema>) {
    return this.material.search(p, body);
  }

  // ---------- диалоги и просьбы ----------

  @Get('projects/:projectId/ai/threads') @InProject('read')
  threads(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext) {
    return this.assistant.threads(p.id, user.id);
  }
  @Get('projects/:projectId/ai/threads/:threadId/runs') @InProject('read')
  runs(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('threadId') id: string) {
    return this.assistant.runs(p.id, user.id, id);
  }
  @Post('projects/:projectId/ai/runs') @InProject('edit')
  createRun(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(createRunSchema) body: z.output<typeof createRunSchema>) {
    return this.assistant.create(p, user.id, body);
  }
  @Get('projects/:projectId/ai/runs/:runId') @InProject('read')
  run(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string) {
    return this.assistant.run(p.id, user.id, id);
  }
  @Post('projects/:projectId/ai/runs/:runId/answer') @InProject('edit') @HttpCode(200)
  answer(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string, @Input(answerSchema) body: z.output<typeof answerSchema>) {
    return this.assistant.answer(p.id, user.id, id, body.text);
  }
  @Post('projects/:projectId/ai/runs/:runId/approve') @InProject('edit') @HttpCode(200)
  approve(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string) {
    return this.assistant.approve(p, user.id, id);
  }
  @Post('projects/:projectId/ai/runs/:runId/cancel') @InProject('edit') @HttpCode(200)
  cancelRun(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string) {
    return this.assistant.cancel(p.id, user.id, id);
  }
  @Post('projects/:projectId/ai/runs/:runId/resume') @InProject('edit') @HttpCode(200)
  resume(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string, @Input(resumeSchema) body: z.output<typeof resumeSchema>) {
    return this.assistant.resume(p, user.id, id, body.baseVersion);
  }
  @Post('projects/:projectId/ai/runs/:runId/accept') @InProject('edit') @HttpCode(200)
  accept(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('runId') id: string, @Input(acceptSchema) body: z.output<typeof acceptSchema>) {
    return this.assistant.accept(p.id, user.id, id, body.how);
  }
}
