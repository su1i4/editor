import { Injectable } from '@nestjs/common';
import {
  can, checkInvariants, createExportSchema, EXPORT_FORMATS, exportSettingsSchema, fileNameOf, loadDocument,
  type ExportError, type ExportPreset, type ExportRecord, type ExportSettings, type ExportStatus, type Role, type createPresetSchema, type reportExportSchema,
} from '@editor/schema';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, forbidden, notFound } from '../common/errors.js';
import type { ProjectEntity } from '../db/entities.js';
import { RenderQueue, StorageService } from '../media/infra.js';

type Row = {
  id: string; runner: 'browser' | 'server'; name: string; status: ExportStatus; progress: number; error_code: ExportError | null;
  settings: ExportSettings; sequence_id: string; range_from: string; range_to: string; doc_version: number; storage_key: string | null;
  size: string | null; created_at: Date; finished_at: Date | null; author: string | null; created_by: string | null;
};
const SELECT = `
  SELECT e.id, e.runner, e.name, e.status, e.progress, e.error_code, e.settings, e.sequence_id, e.range_from, e.range_to, e.doc_version,
         e.storage_key, e.size, e.created_at, e.finished_at, e.created_by, u.name AS author
  FROM exports e LEFT JOIN users u ON u.id = e.created_by`;

/** Одно пространство не занимает всю очередь. */
const OPEN_LIMIT = 3;
const HISTORY = 100;
const PRESET_LIMIT = 200;
/** Файл лежит в хранилище месяц, запись в истории остаётся. */
const FILE_DAYS = 30;

@Injectable()
export class ExportsService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: StorageService,
    private readonly queue: RenderQueue,
  ) {}

  async create(project: ProjectEntity, userId: string, e: z.output<typeof createExportSchema>): Promise<ExportRecord> {
    if (project.deletedAt) throw conflict('PROJECT_IN_TRASH');
    const server = e.runner === 'server';
    let document: unknown = null;
    if (server) {
      const [snapshot] = await this.db.query('SELECT data FROM doc_snapshots WHERE project_id = $1 AND seq = $2', [project.id, e.version]);
      if (!snapshot) throw conflict('DOCUMENT_STALE');
      const doc = loadDocument(snapshot.data);
      if (checkInvariants(doc).length) throw new AppError(422, 'DOCUMENT_INVALID');
      if (!doc.sequences[e.sequenceId]) throw new AppError(400, 'VALIDATION', { fields: ['sequenceId'] });
      document = snapshot.data;
    }
    await this.db.transaction(async (m) => {
      if (server) {
        // Без замка два запроса разом прошли бы мимо лимита.
        await m.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [project.workspaceId]);
        const [{ n }] = await m.query(
          `SELECT count(*)::int AS n FROM exports WHERE workspace_id = $1 AND runner = 'server' AND status IN ('queued', 'running')`,
          [project.workspaceId],
        );
        if (n >= OPEN_LIMIT) throw conflict('EXPORT_LIMIT', { limit: OPEN_LIMIT });
      }
      // Повтор запроса после потерянного ответа не создаёт второй экспорт.
      await m.query(
        `INSERT INTO exports (id, workspace_id, project_id, created_by, runner, name, status, settings, sequence_id, range_from, range_to, doc_version, document)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (id) DO NOTHING`,
        [e.id, project.workspaceId, project.id, userId, e.runner, e.name, server ? 'queued' : 'running', e.settings, e.sequenceId, e.from, e.to, e.version,
          document === null ? null : JSON.stringify(document)],
      );
    });
    const created = await this.one(project.id, e.id);
    if (server) await this.queue.add(e.id);
    return created;
  }

  async list(projectId: string): Promise<ExportRecord[]> {
    const rows: Row[] = await this.db.query(`${SELECT} WHERE e.project_id = $1 ORDER BY e.created_at DESC LIMIT ${HISTORY}`, [projectId]);
    return rows.map(toRecord);
  }

  async one(projectId: string, id: string): Promise<ExportRecord> {
    return toRecord(await this.row(projectId, id));
  }

  /** Пишет только браузер, который делает этот экспорт. */
  async report(projectId: string, userId: string, id: string, r: z.output<typeof reportExportSchema>): Promise<ExportRecord> {
    const row = await this.row(projectId, id);
    if (row.runner !== 'browser' || row.created_by !== userId) throw forbidden();
    await this.db.query(
      `UPDATE exports SET status = $2, progress = $3, size = $4, error_code = $5, updated_at = now(),
         finished_at = CASE WHEN $2 = 'running' THEN NULL ELSE now() END
       WHERE id = $1 AND (status = 'running' OR (status = 'failed' AND error_code = 'INTERRUPTED'))`,
      [id, r.status, r.status === 'done' ? 1 : r.progress, r.size ?? null, r.status === 'failed' ? (r.error ?? 'RENDER_FAILED') : null],
    );
    return this.one(projectId, id);
  }

  /** Воркер сам замечает отмену и бросает работу. */
  async cancel(projectId: string, id: string): Promise<ExportRecord> {
    await this.row(projectId, id);
    await this.db.query(
      `UPDATE exports SET status = 'canceled', document = NULL, finished_at = now(), updated_at = now()
       WHERE id = $1 AND status IN ('queued', 'running')`,
      [id],
    );
    return this.one(projectId, id);
  }

  async url(projectId: string, id: string): Promise<{ url: string }> {
    const row = await this.row(projectId, id);
    if (!row.storage_key) throw notFound();
    return { url: await this.storage.signDownload(row.storage_key, fileNameOf(row.name, row.settings.format)) };
  }

  async remove(projectId: string, id: string): Promise<void> {
    const row = await this.row(projectId, id);
    if (row.status === 'queued' || row.status === 'running') await this.cancel(projectId, id);
    await this.db.query('DELETE FROM exports WHERE id = $1', [id]);
  }

  /** Вкладку закрыли, и сообщить об этом было некому. */
  async cleanup(): Promise<void> {
    await this.db.query(
      `UPDATE exports SET status = 'failed', error_code = 'INTERRUPTED', finished_at = now()
       WHERE runner = 'browser' AND status = 'running' AND updated_at < now() - interval '10 minutes'`,
    );
    await this.db.query(
      `WITH old AS (
         UPDATE exports SET storage_key = NULL
         WHERE storage_key IS NOT NULL AND finished_at < now() - make_interval(days => $1)
         RETURNING 'exports/' || workspace_id || '/' || id || '/' AS prefix)
       INSERT INTO storage_garbage (prefix) SELECT prefix FROM old`,
      [FILE_DAYS],
    );
  }

  // ---------- пресеты ----------

  async presets(workspaceId: string, userId: string): Promise<ExportPreset[]> {
    const rows = await this.db.query(
      'SELECT id, name, shared, settings, created_by FROM export_presets WHERE workspace_id = $1 AND (shared OR created_by = $2) ORDER BY name, id',
      [workspaceId, userId],
    );
    return rows.map((r: { id: string; name: string; shared: boolean; settings: unknown; created_by: string }) => ({
      id: r.id, name: r.name, shared: r.shared, mine: r.created_by === userId, settings: exportSettingsSchema.parse(r.settings),
    }));
  }

  async addPreset(workspaceId: string, userId: string, p: z.output<typeof createPresetSchema>): Promise<ExportPreset> {
    const [{ n }] = await this.db.query('SELECT count(*)::int AS n FROM export_presets WHERE workspace_id = $1', [workspaceId]);
    if (n >= PRESET_LIMIT) throw conflict('EXPORT_LIMIT', { limit: PRESET_LIMIT });
    const id = uuid();
    await this.db.query('INSERT INTO export_presets (id, workspace_id, created_by, name, shared, settings) VALUES ($1, $2, $3, $4, $5, $6)', [
      id, workspaceId, userId, p.name, p.shared, p.settings,
    ]);
    return { id, name: p.name, shared: p.shared, mine: true, settings: p.settings };
  }

  /** Свой удаляет автор, чужой общий только администратор. */
  async removePreset(workspaceId: string, userId: string, role: Role, id: string): Promise<void> {
    const [row] = await this.db.query(
      'SELECT created_by FROM export_presets WHERE id = $1 AND workspace_id = $2 AND (shared OR created_by = $3)',
      [id, workspaceId, userId],
    );
    if (!row) throw notFound();
    if (row.created_by !== userId && !can(role, 'manage')) throw forbidden();
    await this.db.query('DELETE FROM export_presets WHERE id = $1', [id]);
  }

  private async row(projectId: string, id: string): Promise<Row> {
    const [row] = await this.db.query(`${SELECT} WHERE e.id = $1 AND e.project_id = $2`, [id, projectId]);
    if (!row) throw notFound();
    return row;
  }
}

function toRecord(r: Row): ExportRecord {
  // Формат могли убрать из новой версии, а запись в истории осталась.
  const settings = exportSettingsSchema.parse(r.settings.format in EXPORT_FORMATS ? r.settings : { format: 'h264' });
  return {
    id: r.id, runner: r.runner, name: r.name, status: r.status, progress: r.progress, error: r.error_code, size: r.size === null ? null : Number(r.size),
    version: r.doc_version, sequenceId: r.sequence_id, from: Number(r.range_from), to: Number(r.range_to), settings, author: r.author,
    createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, hasFile: r.storage_key !== null,
  };
}
