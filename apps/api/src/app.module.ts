import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessGuard } from './access/access.guard.js';
import { AiController } from './ai/ai.controller.js';
import { AiService } from './ai/ai.service.js';
import { AssistantService } from './ai/assistant.service.js';
import { MaterialService } from './ai/material.service.js';
import { EventsController } from './ai/events.controller.js';
import { EventsService } from './ai/events.service.js';
import { AuthController, MeController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { CleanupService } from './cleanup.service.js';
import { ErrorFilter } from './common/error.filter.js';
import { dbOptions } from './db/options.js';
import { ExportsController } from './exports/exports.controller.js';
import { ExportsService } from './exports/exports.service.js';
import { HealthController } from './health.controller.js';
import { FontsController } from './fonts/fonts.controller.js';
import { FontsService } from './fonts/fonts.service.js';
import { LooksController } from './looks/looks.controller.js';
import { LooksService } from './looks/looks.service.js';
import { MailService } from './mail/mail.service.js';
import { AssetsService } from './media/assets.service.js';
import { AgentQueue, DescribeQueue, MediaQueue, RenderQueue, ShotsQueue, SpeechQueue, StorageService } from './media/infra.js';
import { MediaController } from './media/media.controller.js';
import { UploadsService } from './media/uploads.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { WorkspacesController } from './workspaces/workspaces.controller.js';
import { WorkspacesService } from './workspaces/workspaces.service.js';

@Module({
  imports: [
    TypeOrmModule.forRoot(dbOptions),
    ThrottlerModule.forRoot([{ name: 'default', limit: 600, ttl: 60_000 }]),
  ],
  controllers: [AuthController, MeController, WorkspacesController, ProjectsController, MediaController, ExportsController, LooksController, FontsController, AiController, EventsController, HealthController],
  providers: [
    AuthService, MailService, WorkspacesService, ProjectsService, CleanupService,
    StorageService, MediaQueue, AssetsService, UploadsService, RenderQueue, ExportsService, LooksService, FontsService, SpeechQueue, AiService, ShotsQueue, DescribeQueue, AgentQueue, AssistantService, MaterialService, EventsService,
    { provide: APP_FILTER, useClass: ErrorFilter },
    // Порядок важен: сначала лимит запросов, потом доступ.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class AppModule {}
