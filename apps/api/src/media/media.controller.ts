import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createUploadSchema, signPartsSchema } from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentProject, CurrentWorkspace, InProject, InWorkspace } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { ProjectEntity, WorkspaceEntity } from '../db/entities.js';
import { AssetsService } from './assets.service.js';
import { UploadsService } from './uploads.service.js';

// Папка на тысячу файлов и части по 16 МБ дают много честных запросов.
@Throttle({ default: { limit: 3000, ttl: 60_000 } })
@Controller()
export class MediaController {
  constructor(
    private readonly assets: AssetsService,
    private readonly uploads: UploadsService,
  ) {}

  @Get('projects/:projectId/assets') @InProject('read')
  list(@CurrentProject() p: ProjectEntity) {
    return this.assets.forProject(p.id);
  }

  @Get('workspaces/:workspaceId/usage') @InWorkspace('read')
  usage(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.assets.usage(w.id);
  }

  @Get('workspaces/:workspaceId/assets/:assetId/urls') @InWorkspace('read')
  urls(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.assets.urls(w.id, id);
  }

  @Post('workspaces/:workspaceId/assets/:assetId/retry') @InWorkspace('edit') @HttpCode(200)
  retry(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.assets.retry(w.id, id);
  }

  @Delete('workspaces/:workspaceId/assets/:assetId') @InWorkspace('edit') @HttpCode(204)
  remove(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.assets.remove(w.id, id);
  }

  @Post('workspaces/:workspaceId/uploads') @InWorkspace('edit')
  create(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(createUploadSchema) body: z.output<typeof createUploadSchema>) {
    return this.uploads.create(w.id, user.id, body);
  }

  @Get('workspaces/:workspaceId/uploads/:assetId') @InWorkspace('edit')
  state(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.uploads.state(w.id, id);
  }

  @Post('workspaces/:workspaceId/uploads/:assetId/parts') @InWorkspace('edit') @HttpCode(200)
  sign(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string, @Input(signPartsSchema) body: z.output<typeof signPartsSchema>) {
    return this.uploads.sign(w.id, id, body.parts);
  }

  @Post('workspaces/:workspaceId/uploads/:assetId/complete') @InWorkspace('edit') @HttpCode(200)
  complete(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.uploads.complete(w.id, id);
  }

  @Delete('workspaces/:workspaceId/uploads/:assetId') @InWorkspace('edit') @HttpCode(204)
  cancel(@CurrentWorkspace() w: WorkspaceEntity, @Id('assetId') id: string) {
    return this.uploads.cancel(w.id, id);
  }
}
