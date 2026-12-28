import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AssistantService } from './ai/assistant.service.js';
import { ExportsService } from './exports/exports.service.js';
import { StorageService } from './media/infra.js';
import { ProjectsService } from './projects/projects.service.js';

const EVERY_MS = 3600 * 1000;

/** Сроки хранения и уборка хранилища. */
@Injectable()
export class CleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Cleanup');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: DataSource,
    private readonly projects: ProjectsService,
    private readonly storage: StorageService,
    private readonly exports: ExportsService,
    private readonly assistant: AssistantService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.run().catch((e: unknown) => this.log.error('Очистка не прошла', e instanceof Error ? e.stack : String(e)));
    }, EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Все шаги безопасно повторять, поэтому два сервера могут запустить их одновременно. */
  async run(): Promise<void> {
    const projects = await this.projects.purge();
    await this.db.query(`DELETE FROM sessions WHERE expires_at < now() OR revoked_at < now() - interval '30 days'`);
    await this.db.query(`DELETE FROM email_tokens WHERE expires_at < now()`);
    await this.db.query(`DELETE FROM invitations WHERE expires_at < now()`);
    await this.assets();
    await this.exports.cleanup();
    await this.assistant.cleanup();
    await this.garbage();
    if (projects) this.log.log(`Удалено проектов из корзины: ${projects}`);
  }

  private async assets(): Promise<void> {
    await this.db.query(
      `DELETE FROM assets a USING uploads u WHERE u.asset_id = a.id AND a.status = 'uploading' AND u.expires_at < now()`,
    );
    // Файл, который не попал ни в один проект, месяц ждёт в удалённых и только потом пропадает.
    await this.db.query(
      `UPDATE assets a SET deleted_at = now()
       WHERE deleted_at IS NULL AND status <> 'uploading' AND created_at < now() - interval '30 days'
         AND NOT EXISTS (SELECT 1 FROM project_assets p WHERE p.asset_id = a.id)`,
    );
    await this.db.query(`DELETE FROM assets WHERE deleted_at < now() - interval '30 days'`);
    await this.db.query(`DELETE FROM jobs WHERE finished_at < now() - interval '30 days'`);
  }

  /** Запись удаляем только после файлов: если хранилище недоступно, попробуем через час. */
  private async garbage(): Promise<void> {
    const rows: { id: string; prefix: string; provider_upload_id: string | null }[] = await this.db.query(
      'SELECT id, prefix, provider_upload_id FROM storage_garbage ORDER BY id LIMIT 1000',
    );
    for (const g of rows) {
      if (g.provider_upload_id) await this.storage.abortUpload(`${g.prefix}original`, g.provider_upload_id);
      await this.storage.deletePrefix(g.prefix);
      await this.db.query('DELETE FROM storage_garbage WHERE id = $1', [g.id]);
    }
  }
}
