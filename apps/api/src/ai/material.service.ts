import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { CONSENT_VERSION, preparePrice, SHOTS_VERSION, type Found, type MaterialState, type PrepareJob, type prepareSchema, type searchSchema, type ShotMeta, type Shots } from '@editor/schema';
import { creditsOf, Embedder, mayUseMaterial, reserve, searchMaterial, serviceCan, spaceSettings, type Query } from '@editor/ai-store';
import { assetPrefix } from '@editor/storage';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, notFound } from '../common/errors.js';
import { config } from '../config.js';
import type { ProjectEntity } from '../db/entities.js';
import { ShotsQueue, StorageService } from '../media/infra.js';

type JobRow = { id: string; type: PrepareJob['type']; ref_id: string; status: PrepareJob['status']; progress: number; error_code: PrepareJob['error']; created_at: Date };
const JOBS = `SELECT j.id, j.type, j.ref_id, j.status, j.progress, j.error_code, j.created_at FROM jobs j JOIN project_assets p ON p.asset_id = j.ref_id AND p.project_id = $1 WHERE j.type IN ('shots', 'describe')`;
const OPEN_LIMIT = 200;

/** Разбор материала и поиск по нему (раздел 35, AI-04, AI-05, AI-07). */
@Injectable()
export class MaterialService implements OnApplicationShutdown {
  private readonly embedder = new Embedder(config.REDIS_URL, async () => (await serviceCan(this.q, 'search')).length > 0);
  constructor(private readonly db: DataSource, private readonly storage: StorageService, private readonly shotsQueue: ShotsQueue) {}
  onApplicationShutdown() { return this.embedder.close(); }
  private readonly q: Query = (sql, params) => this.db.query(sql, params);

  async state(p: ProjectEntity): Promise<MaterialState> {
    const [vision, agent, files, jobs] = await Promise.all([
      serviceCan(this.q, 'shots'), serviceCan(this.q, 'agent'),
      this.q<{ id: string; kind: string; meta: { duration?: number } | null; speech: boolean; steps: string[] | null }>(
        `SELECT a.id, a.kind, a.meta, EXISTS (SELECT 1 FROM transcripts t WHERE t.asset_id = a.id) AS speech,
                (SELECT array_agg(step) FROM media_analysis m WHERE m.asset_id = a.id AND (m.step <> 'shots' OR m.version = ${SHOTS_VERSION})) AS steps
         FROM assets a JOIN project_assets p ON p.asset_id = a.id WHERE p.project_id = $1 AND a.status = 'ready' AND a.kind IN ('video', 'audio') AND a.deleted_at IS NULL ORDER BY a.id`, [p.id]),
      this.q<JobRow>(`SELECT DISTINCT ON (ref_id) * FROM (${JOBS}) x ORDER BY ref_id, created_at DESC, type`, [p.id]),
    ]);
    return {
      available: vision.length > 0, describes: agent.includes('vision'),
      files: files.map((f) => ({ assetId: f.id, speech: f.speech, shots: !!f.steps?.includes('shots'), described: f.kind === 'audio' || !!f.steps?.includes('described'), duration: f.meta?.duration ?? 0 })),
      jobs: jobs.filter((j) => j.status !== 'done').map(toJob),
    };
  }

  async prepare(p: ProjectEntity, userId: string, body: z.output<typeof prepareSchema>): Promise<MaterialState> {
    if (p.deletedAt) throw conflict('PROJECT_IN_TRASH');
    const space = await spaceSettings(this.q, p.workspaceId);
    if (space.hidden) throw conflict('AI_OFF');
    const consents = await this.q<{ scope: string }>('SELECT scope FROM ai_consents WHERE workspace_id = $1 AND user_id = $2 AND revoked_at IS NULL AND text_version = $3', [p.workspaceId, userId, CONSENT_VERSION]);
    if (!consents.some((c) => c.scope === 'analysis')) throw new AppError(403, 'CONSENT_REQUIRED', { scope: 'analysis' });
    if (body.describe && !(await mayUseMaterial(this.q, p.workspaceId, userId, CONSENT_VERSION))) throw new AppError(403, 'CONSENT_REQUIRED', { scope: 'material' });
    if (!(await serviceCan(this.q, 'shots')).length || (body.describe && !(await serviceCan(this.q, 'agent')).includes('vision'))) throw conflict('AI_DISABLED');
    const ids = [...new Set(body.assetIds)];
    const added = await this.db.transaction(async (m) => {
      const q: Query = (sql, params) => m.query(sql, params);
      await q('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [p.workspaceId]);
      const files = await q<{ id: string; status: string; kind: string; meta: { duration?: number } | null }>(
        `SELECT a.id, a.status, a.kind, a.meta FROM assets a JOIN project_assets p ON p.asset_id = a.id AND p.project_id = $1 WHERE a.id = ANY($2::uuid[]) AND a.workspace_id = $3 AND a.deleted_at IS NULL AND a.kind IN ('video', 'audio')`, [p.id, ids, p.workspaceId]);
      if (files.length !== ids.length) throw notFound();
      if (files.some((f) => f.status !== 'ready')) throw conflict('ASSET_NOT_READY');
      const [open] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM jobs WHERE workspace_id = $1 AND type IN ('shots', 'describe') AND status IN ('queued', 'running')`, [p.workspaceId]);
      if (open!.n + ids.length > OPEN_LIMIT) throw conflict('TOO_MANY', { limit: OPEN_LIMIT });
      const fresh: string[] = [];
      for (const f of files) {
        // Файл уже разбирают: вторая задача не нужна и не оплачивается.
        const rows = await q<{ id: string }>(
          `INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input)
           SELECT $1, 'shots', $2, $3, 'queued', $4, $5, $6 WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE ref_id = $3 AND type IN ('shots', 'describe') AND status IN ('queued', 'running'))
           ON CONFLICT DO NOTHING RETURNING id`, [uuid(), p.workspaceId, f.id, p.id, userId, JSON.stringify({ describe: body.describe && f.kind === 'video' })]);
        if (!rows[0]) continue;
        // Склейки и лица считает наш сервер, это бесплатно. Платят за описания.
        if (body.describe && f.kind === 'video') {
          const credits = preparePrice(f.meta?.duration ?? 0);
          const r = await reserve(q, { workspaceId: p.workspaceId, userId, ref: rows[0].id, credits, cap: space.monthlyCap });
          if (r !== 'ok') { const { left, month } = await creditsOf(q, p.workspaceId); throw new AppError(402, 'CREDITS_EXHAUSTED', { need: credits, left, month, cap: r === 'cap' ? space.monthlyCap : null }); }
        }
        fresh.push(rows[0].id);
      }
      return fresh;
    });
    await Promise.all(added.map((id) => this.shotsQueue.add(id)));
    return this.state(p);
  }

  async search(p: ProjectEntity, body: z.output<typeof searchSchema>): Promise<Found> {
    const vector = await this.embedder.query(body.query);
    const rows = await searchMaterial(this.q, { projectId: p.id, query: body.query, vector, kinds: body.kinds, limit: body.limit });
    return {
      byMeaning: vector !== null,
      results: await Promise.all(rows.map(async (r) => ({
        id: r.id, assetId: r.assetId, kind: r.kind, from: r.from, to: r.to, text: r.text, quality: r.quality,
        thumb: r.meta.frames?.[0] ? await this.storage.signGet(`${assetPrefix(p.workspaceId, r.assetId)}${r.meta.frames[0]}`) : null,
      }))),
    };
  }

  /** Склейки и лица: ими пользуются TL-24 и CL-30, помощник для этого не нужен. */
  async shots(p: ProjectEntity): Promise<Shots> {
    const rows = await this.q<{ asset_id: string; from: number; to: number; meta: ShotMeta }>(
      `SELECT s.asset_id, s.start_tick::float8 AS "from", s.end_tick::float8 AS "to", s.meta FROM media_segments s JOIN project_assets p ON p.asset_id = s.asset_id WHERE p.project_id = $1 AND s.kind = 'shot' ORDER BY s.asset_id, s.number`, [p.id]);
    return rows.map((r) => ({ assetId: r.asset_id, from: r.from, to: r.to, cut: r.meta.cut !== false, faces: r.meta.faces ?? [] }));
  }

  /** Раздел 24: отзыв согласия удаляет собранное. Если его дал ещё кто-то из участников, общий разбор остаётся. */
  async revoked(workspaceId: string, scope: string): Promise<void> {
    if (scope !== 'analysis' && scope !== 'material') return;
    if ((await this.q('SELECT 1 FROM ai_consents WHERE workspace_id = $1 AND scope = $2 AND revoked_at IS NULL', [workspaceId, scope])).length) return;
    await this.q(`UPDATE jobs SET status = 'canceled', finished_at = now(), updated_at = now() WHERE workspace_id = $1 AND type IN ('describe', $2) AND status IN ('queued', 'running')`, [workspaceId, scope === 'analysis' ? 'shots' : 'describe']);
    const mine = 'asset_id IN (SELECT id FROM assets WHERE workspace_id = $1)';
    if (scope === 'material') {
      await this.q(`UPDATE media_segments SET text = '', vector = NULL, meta = meta - '{who,action,place,size,sign,undescribed}'::text[] WHERE kind = 'shot' AND ${mine}`, [workspaceId]);
      await this.q(`DELETE FROM media_analysis WHERE step = 'described' AND ${mine}`, [workspaceId]);
      return;
    }
    const files = await this.q<{ asset_id: string }>(`SELECT DISTINCT asset_id FROM media_analysis WHERE step = 'shots' AND ${mine}`, [workspaceId]);
    await this.q(`DELETE FROM media_segments WHERE kind IN ('shot', 'sound') AND ${mine}`, [workspaceId]);
    await this.q(`DELETE FROM media_analysis WHERE step IN ('shots', 'described') AND ${mine}`, [workspaceId]);
    for (const f of files) await this.storage.deletePrefix(`${assetPrefix(workspaceId, f.asset_id)}frames/`);
  }
}
const toJob = (r: JobRow): PrepareJob => ({ id: r.id, type: r.type, assetId: r.ref_id, status: r.status, progress: r.progress, error: r.status === 'failed' ? (r.error_code ?? 'SHOTS_FAILED') : null, createdAt: r.created_at.toISOString() });
