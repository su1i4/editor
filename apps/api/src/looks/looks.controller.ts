import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { createEffectPresetSchema, createLutSchema, type Role } from '@editor/schema';
import type { z } from 'zod';
import { Auth, CurrentRole, CurrentWorkspace, InWorkspace } from '../access/access.decorators.js';
import { Id, Input } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { WorkspaceEntity } from '../db/entities.js';
import { LooksService } from './looks.service.js';

@Controller('workspaces/:workspaceId')
export class LooksController {
  constructor(private readonly looks: LooksService) {}

  @Get('luts') @InWorkspace('read')
  luts(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.looks.luts(w.id);
  }
  @Get('luts/:lutId') @InWorkspace('read')
  lut(@CurrentWorkspace() w: WorkspaceEntity, @Id('lutId') id: string) {
    return this.looks.lut(w.id, id);
  }
  @Post('luts') @InWorkspace('edit')
  addLut(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(createLutSchema) body: z.output<typeof createLutSchema>) {
    return this.looks.addLut(w.id, user.id, body);
  }
  @Delete('luts/:lutId') @InWorkspace('edit') @HttpCode(204)
  removeLut(@CurrentWorkspace() w: WorkspaceEntity, @Id('lutId') id: string) {
    return this.looks.removeLut(w.id, id);
  }

  @Get('effect-presets') @InWorkspace('read')
  presets(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext) {
    return this.looks.presets(w.id, user.id);
  }
  @Post('effect-presets') @InWorkspace('edit')
  addPreset(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Input(createEffectPresetSchema) body: z.output<typeof createEffectPresetSchema>) {
    return this.looks.addPreset(w.id, user.id, body);
  }
  @Delete('effect-presets/:effectPresetId') @InWorkspace('edit') @HttpCode(204)
  removePreset(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @CurrentRole() role: Role, @Id('effectPresetId') id: string) {
    return this.looks.removePreset(w.id, user.id, role, id);
  }
}
