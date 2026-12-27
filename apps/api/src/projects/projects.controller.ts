import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import {
  createProjectSchema, listProjectsSchema, saveDocumentSchema, updateProjectSchema, type Role,
} from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentProject, CurrentRole, CurrentWorkspace, InProject, InWorkspace } from '../access/access.decorators.js';
import { Input, QueryInput } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { ProjectEntity, WorkspaceEntity } from '../db/entities.js';
import { ProjectsService, toProject } from './projects.service.js';

@Controller()
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get('workspaces/:workspaceId/projects') @InWorkspace('read')
  list(@CurrentWorkspace() w: WorkspaceEntity, @CurrentRole() role: Role, @QueryInput(listProjectsSchema) query: z.output<typeof listProjectsSchema>) {
    return this.projects.list(w.id, role, query);
  }

  @Post('workspaces/:workspaceId/projects') @InWorkspace('edit')
  async create(@CurrentWorkspace() w: WorkspaceEntity, @CurrentRole() role: Role, @Auth() { user }: AuthContext, @Input(createProjectSchema) body: z.output<typeof createProjectSchema>) {
    return toProject(await this.projects.create(w.id, user.id, body), role);
  }

  @Get('projects/:projectId') @InProject('read')
  get(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role) {
    return toProject(p, role);
  }

  @Patch('projects/:projectId') @InProject('edit')
  async rename(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role, @Input(updateProjectSchema) body: z.output<typeof updateProjectSchema>) {
    return toProject(await this.projects.rename(p, body.name), role);
  }

  @Post('projects/:projectId/duplicate') @InProject('edit')
  async duplicate(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role, @Auth() { user }: AuthContext, @Input(updateProjectSchema) body: z.output<typeof updateProjectSchema>) {
    return toProject(await this.projects.duplicate(p, user.id, body.name), role);
  }

  @Post('projects/:projectId/archive') @InProject('edit') @HttpCode(200)
  async archive(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role) {
    return toProject(await this.projects.archive(p, true), role);
  }

  @Post('projects/:projectId/unarchive') @InProject('edit') @HttpCode(200)
  async unarchive(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role) {
    return toProject(await this.projects.archive(p, false), role);
  }

  @Delete('projects/:projectId') @InProject('edit')
  async trash(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role) {
    return toProject(await this.projects.trash(p), role);
  }

  @Post('projects/:projectId/restore') @InProject('edit') @HttpCode(200)
  async restore(@CurrentProject() p: ProjectEntity, @CurrentRole() role: Role) {
    return toProject(await this.projects.restore(p), role);
  }

  @Get('projects/:projectId/document') @InProject('read')
  document(@CurrentProject() p: ProjectEntity) {
    return this.projects.document(p);
  }

  @Put('projects/:projectId/document') @InProject('edit')
  save(@CurrentProject() p: ProjectEntity, @Auth() { user }: AuthContext, @Input(saveDocumentSchema) body: z.output<typeof saveDocumentSchema>) {
    return this.projects.save(p, user.id, body.baseVersion, body.document, body.saveId);
  }
}
