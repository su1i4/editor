import { Injectable } from '@nestjs/common';
import { consentFor, CONSENT_VERSION, type AiJob, type Consent, type ConsentScope, type createAiJobSchema, type SpeechError, type SpeechLanguage, type SpeechProvider, type SpeechState } from '@editor/schema';
import { spaceSettings } from '@editor/ai-store';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, notFound } from '../common/errors.js';
import type { ProjectEntity } from '../db/entities.js';
import { SpeechQueue, StorageService } from '../media/infra.js';

type JobRow = { id: string; ref_id: string; status: AiJob['status']; progress: number; error_code: SpeechError | null; created_at: Date };
type TranscriptRow = { id: string; asset_id: string; language: SpeechLanguage; model: string; storage_key: string; duration: string; words: number; speakers: number; created_at: Date };

/** Одно пространство не занимает всю очередь. */
const OPEN_LIMIT = 200;
/** Задача видна в любом проекте, где есть её файл: расшифровка общая. */
const JOBS = `SELECT j.id, j.ref_id, j.status, j.progress, j.error_code, j.created_at FROM jobs j JOIN project_assets p ON p.asset_id = j.ref_id AND p.project_id = $1 WHERE j.type = 'speech'`;

@Injectable()
export class AiService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: StorageService,
    private readonly queue: SpeechQueue,
  ) {}

  async speech(projectId: string): Promise<SpeechState> {
    const [available, jobs, transcripts] = await Promise.all([
      this.available(),
      // Последняя задача на файл: прошлые неудачи человеку уже не нужны.
      this.db.query(`SELECT DISTINCT ON (ref_id) * FROM (${JOBS}) x ORDER BY ref_id, created_at DESC`, [projectId]) as Promise<JobRow[]>,
      this.db.query('SELECT t.* FROM transcripts t JOIN project_assets p ON p.asset_id = t.asset_id WHERE p.project_id = $1 ORDER BY t.asset_id', [projectId]) as Promise<TranscriptRow[]>,
    ]);
    return {
      available, jobs: jobs.filter((j) => j.status !== 'done').map(toJob),
      transcripts: await Promise.all(transcripts.map(async (t) => ({
        id: t.id, assetId: t.asset_id, language: t.language, model: t.model, duration: Number(t.duration), words: t.words, speakers: t.speakers, createdAt: t.created_at.toISOString(), url: await this.storage.signGet(t.storage_key),
      }))),
    };
  }

  async create(project: ProjectEntity, userId: string, body: z.output<typeof createAiJobSchema>): Promise<AiJob[]> {
    if (project.deletedAt) throw conflict('PROJECT_IN_TRASH');
    if ((await spaceSettings((sql, params) => this.db.query(sql, params), project.workspaceId)).hidden) throw conflict('AI_OFF');
    const scope = consentFor(body.provider);
    if (!(await this.consents(project.workspaceId, userId)).some((c) => c.scope === scope)) throw new AppError(403, 'CONSENT_REQUIRED', { scope });
    if (!(await this.available()).includes(body.provider)) throw conflict('AI_DISABLED');
    const ids = [...new Set(body.assetIds)];
    const added = await this.db.transaction(async (m) => {
      await m.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [project.workspaceId]);
      const files: { id: string; status: string }[] = await m.query(
        `SELECT a.id, a.status FROM assets a JOIN project_assets p ON p.asset_id = a.id AND p.project_id = $1 WHERE a.id = ANY($2::uuid[]) AND a.workspace_id = $3 AND a.deleted_at IS NULL`,
        [project.id, ids, project.workspaceId],
      );
      if (files.length !== ids.length) throw notFound();
      if (files.some((f) => f.status !== 'ready')) throw conflict('ASSET_NOT_READY');
      const [{ n }] = await m.query(`SELECT count(*)::int AS n FROM jobs WHERE workspace_id = $1 AND type = 'speech' AND status IN ('queued', 'running')`, [project.workspaceId]);
      if (n + ids.length > OPEN_LIMIT) throw conflict('TOO_MANY', { limit: OPEN_LIMIT });
      const fresh: string[] = [];
      for (const assetId of ids) {
        // Файл уже расшифровывают: вернём ту же задачу.
        const rows = await m.query(
          `INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input) VALUES ($1, 'speech', $2, $3, 'queued', $4, $5, $6)
           ON CONFLICT (ref_id) WHERE type = 'speech' AND status IN ('queued', 'running') DO NOTHING RETURNING id`,
          [uuid(), project.workspaceId, assetId, project.id, userId, { language: body.language, provider: body.provider, speakers: body.speakers }],
        );
        if (rows[0]) fresh.push(rows[0].id);
      }
      return fresh;
    });
    await Promise.all(added.map((id) => this.queue.add(id)));
    const rows: JobRow[] = await this.db.query(`${JOBS} AND j.ref_id = ANY($2::uuid[]) AND (j.status IN ('queued', 'running') OR j.id = ANY($3::uuid[])) ORDER BY j.id`, [project.id, ids, added]);
    return rows.map(toJob);
  }

  async job(projectId: string, id: string): Promise<AiJob> {
    const [row] = await this.db.query(`${JOBS} AND j.id = $2`, [projectId, id]);
    if (!row) throw notFound();
    return toJob(row);
  }

  /** Воркер сам замечает отмену и бросает работу. */
  async cancel(projectId: string, id: string): Promise<AiJob> {
    await this.job(projectId, id);
    await this.db.query(`UPDATE jobs SET status = 'canceled', finished_at = now(), updated_at = now() WHERE id = $1 AND status IN ('queued', 'running')`, [id]);
    return this.job(projectId, id);
  }

  async available(): Promise<SpeechProvider[]> {
    const [row] = await this.db.query(`SELECT can FROM ai_services WHERE name = 'speech' AND seen_at > now() - interval '1 minute'`);
    return row?.can ?? [];
  }

  // ---------- разрешения ----------

  async consents(workspaceId: string, userId: string): Promise<Consent[]> {
    const rows: { id: string; scope: ConsentScope; created_at: Date }[] = await this.db.query(
      'SELECT id, scope, created_at FROM ai_consents WHERE workspace_id = $1 AND user_id = $2 AND revoked_at IS NULL AND text_version = $3 ORDER BY created_at', [workspaceId, userId, CONSENT_VERSION],
    );
    return rows.map((r) => ({ id: r.id, scope: r.scope, createdAt: r.created_at.toISOString() }));
  }

  async give(workspaceId: string, userId: string, body: { scope: ConsentScope; version: number }): Promise<Consent[]> {
    // Старая версия текста закрывается: в базе видно, на что именно человек соглашался и когда.
    await this.db.query('UPDATE ai_consents SET revoked_at = now() WHERE workspace_id = $1 AND user_id = $2 AND scope = $3 AND revoked_at IS NULL AND text_version <> $4', [workspaceId, userId, body.scope, body.version]);
    await this.db.query(
      `INSERT INTO ai_consents (id, workspace_id, user_id, scope, text_version) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (workspace_id, user_id, scope) WHERE revoked_at IS NULL DO NOTHING`,
      [uuid(), workspaceId, userId, body.scope, body.version],
    );
    return this.consents(workspaceId, userId);
  }

  /** Возвращает, что именно запретили: по этому решаем, что остановить и удалить. */
  async revoke(workspaceId: string, userId: string, id: string): Promise<ConsentScope> {
    const [rows] = await this.db.query('UPDATE ai_consents SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND revoked_at IS NULL RETURNING scope', [id, workspaceId, userId]);
    if (!rows.length) throw notFound();
    return rows[0].scope;
  }
}

const toJob = (r: JobRow): AiJob => ({ id: r.id, type: 'speech', assetId: r.ref_id, status: r.status, progress: r.progress, error: r.status === 'failed' ? (r.error_code ?? 'SPEECH_FAILED') : null, createdAt: r.created_at.toISOString() });
