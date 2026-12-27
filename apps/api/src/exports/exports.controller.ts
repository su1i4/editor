import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { createExportSchema, createPresetSchema, reportExportSchema, type Role } from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentProject, CurrentRole, CurrentWorkspace, InProject, InWorkspace } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { ProjectEntity, WorkspaceEntity } from '../db/entities.js';
import { ExportsService } from './exports.service.js';

@Controller()
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get('projects/:projectId/exports') @InProject('read')
  list(@CurrentProject() p: ProjectEntity) {
    return this.exports.list(p.id);
  }

  @Post('projects/:projectId/exports') @InProject('edit')
  create(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(createExportSchema) body: z.output<typeof createExportSchema>) {
    return this.exports.create(p, user.id, body);
  }

  @Patch('projects/:projectId/exports/:exportId') @InProject('edit')
  report(
    @CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Id('exportId') id: string,
    @Input(reportExportSchema) body: z.output<typeof reportExportSchema>,
  ) {
    return this.exports.report(p.id, user.id, id, body);
  }

  @Post('projects/:projectId/exports/:exportId/cancel') @InProject('edit') @HttpCode(200)
  cancel(@CurrentProject() p: ProjectEntity, @Id('exportId') id: string) {
    return this.exports.cancel(p.id, id);
  }

  @Get('projects/:projectId/exports/:exportId/url') @InProject('read')
  url(@CurrentProject() p: ProjectEntity, @Id('exportId') id: string) {
    return this.exports.url(p.id, id);
  }

  @Delete('projects/:projectId/exports/:exportId') @InProject('edit') @HttpCode(204)
  remove(@CurrentProject() p: ProjectEntity, @Id('exportId') id: string) {
    return this.exports.remove(p.id, id);
  }

  @Get('workspaces/:workspaceId/export-presets') @InWorkspace('read')
  presets(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext) {
    return this.exports.presets(w.id, user.id);
  }

  @Post('workspaces/:workspaceId/export-presets') @InWorkspace('edit')
  addPreset(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(createPresetSchema) body: z.output<typeof createPresetSchema>) {
    return this.exports.addPreset(w.id, user.id, body);
  }

  @Delete('workspaces/:workspaceId/export-presets/:presetId') @InWorkspace('edit') @HttpCode(204)
  removePreset(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @CurrentRole() role: Role, @Id('presetId') id: string) {
    return this.exports.removePreset(w.id, user.id, role, id);
  }
}
