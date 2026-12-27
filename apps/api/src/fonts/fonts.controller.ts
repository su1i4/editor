import { Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Auth, CurrentWorkspace, InWorkspace, SignedIn } from '../access/access.decorators.js';
import { Id } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import type { WorkspaceEntity } from '../db/entities.js';
import { FontsService } from './fonts.service.js';

/** Файл под этим адресом никогда не меняется, браузер может держать его сколько угодно. */
const send = (res: Response, bytes: Buffer) => {
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('font/ttf').send(bytes);
};

@Controller()
export class FontsController {
  constructor(private readonly fonts: FontsService) {}

  @Get('fonts/:family/:file') @SignedIn()
  async catalog(@Param('family') family: string, @Param('file') file: string, @Res() res: Response) {
    send(res, await this.fonts.catalog(`g:${family}/${file}`));
  }
  @Get('workspaces/:workspaceId/fonts') @InWorkspace('read')
  list(@CurrentWorkspace() w: WorkspaceEntity) {
    return this.fonts.list(w.id);
  }
  @Get('workspaces/:workspaceId/fonts/:fontId') @InWorkspace('read')
  async file(@CurrentWorkspace() w: WorkspaceEntity, @Id('fontId') id: string, @Res() res: Response) {
    send(res, await this.fonts.file(w.id, id));
  }
  @Post('workspaces/:workspaceId/fonts') @InWorkspace('edit')
  add(@CurrentWorkspace() w: WorkspaceEntity, @Auth() { user }: AuthContext, @Req() req: Request) {
    return this.fonts.add(w.id, user.id, req.body);
  }
  @Delete('workspaces/:workspaceId/fonts/:fontId') @InWorkspace('edit') @HttpCode(204)
  remove(@CurrentWorkspace() w: WorkspaceEntity, @Id('fontId') id: string) {
    return this.fonts.remove(w.id, id);
  }
}
