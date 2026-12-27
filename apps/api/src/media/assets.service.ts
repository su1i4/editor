import { Injectable } from '@nestjs/common';
import type { Asset, AssetError, AssetKind, AssetMeta, AssetStatus, SpriteInfo, Usage } from '@editor/schema';
import { DataSource, type EntityManager } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { conflict, notFound } from '../common/errors.js';
import { MediaQueue, StorageService } from './infra.js';

type Row = {
  id: string;
  workspace_id: string;
  name: string;
  size: string;
  kind: AssetKind | null;
  status: AssetStatus;
  error_code: AssetError | null;
  meta: AssetMeta | null;
  progress: number | null;
  posterKey: string | null;
  proxyKey: string | null;
  waveKey: string | null;
  mezzanineKey: string | null;
  spriteKey: string | null;
  sprite: SpriteInfo | null;
};

const SELECT = `
  SELECT a.id, a.workspace_id, a.name, a.size, a.kind, a.status, a.error_code, a.meta,
         (SELECT j.progress FROM jobs j WHERE j.ref_id = a.id AND j.type = 'media' ORDER BY j.created_at DESC LIMIT 1) AS progress,
         max(d.storage_key) FILTER (WHERE d.kind = 'poster') AS "posterKey",
         max(d.storage_key) FILTER (WHERE d.kind = 'proxy') AS "proxyKey",
         max(d.storage_key) FILTER (WHERE d.kind = 'waveform') AS "waveKey",
         max(d.storage_key) FILTER (WHERE d.kind = 'mezzanine') AS "mezzanineKey",
         max(d.storage_key) FILTER (WHERE d.kind = 'sprite') AS "spriteKey",
         (array_agg(d.meta) FILTER (WHERE d.kind = 'sprite'))[1] AS sprite
  FROM assets a LEFT JOIN asset_derivatives d ON d.asset_id = a.id`;

@Injectable()
export class AssetsService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: StorageService,
    private readonly queue: MediaQueue,
  ) {}

  async forProject(projectId: string): Promise<Asset[]> {
    const rows: Row[] = await this.db.query(
      `${SELECT} JOIN project_assets p ON p.asset_id = a.id WHERE p.project_id = $1 GROUP BY a.id ORDER BY a.id`,
      [projectId],
    );
    return Promise.all(rows.map((r) => this.toAsset(r)));
  }

  async one(workspaceId: string, id: string): Promise<Asset> {
    return this.toAsset(await this.row(workspaceId, id));
  }

  async urls(workspaceId: string, id: string) {
    const r = await this.row(workspaceId, id);
    if (r.status === 'uploading') throw conflict('ASSET_NOT_READY');
    return this.sign(r);
  }

  private async sign(r: Row) {
    const sign = (key: string | null) => (key ? this.storage.signGet(key) : null);
    const [original, proxy, waveform, mezzanine] = await Promise.all([
      this.storage.signGet(`${this.storage.prefix(r.workspace_id, r.id)}original`),
      sign(r.proxyKey), sign(r.waveKey), sign(r.mezzanineKey),
    ]);
    return { original, proxy, waveform, mezzanine };
  }

  async usage(workspaceId: string, m: EntityManager = this.db.manager): Promise<Usage> {
    const [row] = await m.query(
      `SELECT w.storage_limit AS limit, w.file_limit AS "fileLimit",
              (SELECT coalesce(sum(size), 0) FROM assets WHERE workspace_id = w.id AND deleted_at IS NULL) AS used
       FROM workspaces w WHERE w.id = $1`,
      [workspaceId],
    );
    return { used: Number(row.used), limit: Number(row.limit), fileLimit: Number(row.fileLimit) };
  }

  /** Повторная обработка после сбоя. Отклонённый по содержанию файл тоже можно попробовать ещё раз. */
  async retry(workspaceId: string, id: string): Promise<Asset> {
    const jobId = await this.db.transaction(async (m) => {
      const [rows] = await m.query(
        `UPDATE assets SET status = 'queued', error_code = NULL
         WHERE id = $1 AND workspace_id = $2 AND status = 'failed' AND deleted_at IS NULL RETURNING id`,
        [id, workspaceId],
      );
      return rows.length ? this.createJob(m, workspaceId, id) : null;
    });
    if (jobId) await this.queue.add(jobId);
    return this.one(workspaceId, id);
  }

  /** Файл лежит в удалённых 30 дней: за это время его вернёт откат документа. */
  async remove(workspaceId: string, id: string): Promise<void> {
    const [rows] = await this.db.query(
      `UPDATE assets a SET deleted_at = now()
       WHERE a.id = $1 AND a.workspace_id = $2 AND a.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM project_assets p WHERE p.asset_id = a.id)
       RETURNING a.id`,
      [id, workspaceId],
    );
    if (rows.length) return;
    await this.row(workspaceId, id);
    throw conflict('ASSET_IN_USE');
  }

  async createJob(m: EntityManager, workspaceId: string, assetId: string): Promise<string> {
    const id = uuid();
    await m.query(`INSERT INTO jobs (id, type, workspace_id, ref_id, status) VALUES ($1, 'media', $2, $3, 'queued')`, [
      id, workspaceId, assetId,
    ]);
    return id;
  }

  private async row(workspaceId: string, id: string): Promise<Row> {
    const [row] = await this.db.query(
      `${SELECT} WHERE a.id = $1 AND a.workspace_id = $2 AND a.deleted_at IS NULL GROUP BY a.id`,
      [id, workspaceId],
    );
    if (!row) throw notFound();
    return row;
  }

  private async toAsset(r: Row): Promise<Asset> {
    return {
      id: r.id, name: r.name, size: Number(r.size), kind: r.kind, status: r.status, error: r.error_code,
      progress: r.status === 'processing' ? r.progress : null,
      meta: r.meta,
      posterUrl: r.posterKey && (await this.storage.signGet(r.posterKey)),
      sprite: r.spriteKey && r.sprite ? { ...r.sprite, url: await this.storage.signGet(r.spriteKey) } : null,
      hasProxy: r.proxyKey !== null,
      urls: r.status === 'uploading' ? null : await this.sign(r),
    };
  }
}
