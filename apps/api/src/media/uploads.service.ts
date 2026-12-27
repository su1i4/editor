import { Injectable } from '@nestjs/common';
import {
  partCount, partLength, partSizeFor,
  type createUploadResultSchema, type createUploadSchema, type UploadState,
} from '@editor/schema';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, notFound } from '../common/errors.js';
import { AssetsService } from './assets.service.js';
import { MediaQueue, StorageService } from './infra.js';

type UploadRow = { size: number; partSize: number; uploadId: string; key: string };

export const UPLOAD_DAYS = 7;

@Injectable()
export class UploadsService {
  constructor(
    private readonly db: DataSource,
    private readonly storage: StorageService,
    private readonly assets: AssetsService,
    private readonly queue: MediaQueue,
  ) {}

  async create(
    workspaceId: string,
    userId: string,
    input: z.output<typeof createUploadSchema>,
  ): Promise<z.output<typeof createUploadResultSchema>> {
    // 1. Своя прерванная выгрузка того же файла: продолжаем с места обрыва.
    const [open] = await this.db.query(
      `SELECT id FROM assets
       WHERE workspace_id = $1 AND created_by = $2 AND fingerprint = $3 AND size = $4 AND status = 'uploading'
       ORDER BY created_at DESC LIMIT 1`,
      [workspaceId, userId, input.fingerprint, input.size],
    );
    if (open) {
      const upload = await this.state(workspaceId, open.id).catch((e: unknown) => {
        if (e instanceof AppError && e.code === 'NOT_FOUND') return null;
        throw e;
      });
      if (upload) return { kind: 'upload', upload };
    }

    // 2. Похожий файл уже есть: просим полный хеш и только по нему решаем.
    const similar: { id: string; sha256: string }[] = await this.db.query(
      `SELECT id, sha256 FROM assets
       WHERE workspace_id = $1 AND fingerprint = $2 AND size = $3 AND status = 'ready' AND deleted_at IS NULL AND sha256 IS NOT NULL`,
      [workspaceId, input.fingerprint, input.size],
    );
    if (similar.length) {
      if (!input.sha256) return { kind: 'confirm' };
      const same = similar.find((a) => a.sha256 === input.sha256);
      if (same) return { kind: 'duplicate', asset: await this.assets.one(workspaceId, same.id) };
    }

    // 3. Новый файл. Место занимаем до обращения к хранилищу и под замком: иначе две выгрузки вместе превысят квоту.
    const id = uuid();
    const partSize = partSizeFor(input.size);
    await this.db.transaction(async (m) => {
      await m.query('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId]);
      const usage = await this.assets.usage(workspaceId, m);
      if (input.size > usage.fileLimit) throw new AppError(413, 'FILE_TOO_LARGE', { limit: usage.fileLimit });
      if (usage.used + input.size > usage.limit) throw new AppError(413, 'QUOTA_EXCEEDED', usage);
      await m.query(
        `INSERT INTO assets (id, workspace_id, created_by, name, size, fingerprint, status) VALUES ($1, $2, $3, $4, $5, $6, 'uploading')`,
        [id, workspaceId, userId, input.name, input.size, input.fingerprint],
      );
    });
    try {
      const uploadId = await this.storage.createUpload(this.key(workspaceId, id));
      await this.db.query(
        `INSERT INTO uploads (asset_id, provider_upload_id, part_size, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))`,
        [id, uploadId, partSize, UPLOAD_DAYS],
      );
    } catch (e) {
      await this.db.query('DELETE FROM assets WHERE id = $1', [id]);
      throw e;
    }
    return { kind: 'upload', upload: { assetId: id, size: input.size, partSize, uploaded: [] } };
  }

  async state(workspaceId: string, assetId: string): Promise<UploadState> {
    const u = await this.find(workspaceId, assetId);
    const parts = await this.storage.listParts(u.key, u.uploadId);
    if (!parts) {
      // Хранилище само удалило старую выгрузку, продолжать нечего.
      await this.db.query(`DELETE FROM assets WHERE id = $1 AND status = 'uploading'`, [assetId]);
      throw notFound();
    }
    return {
      assetId, size: u.size, partSize: u.partSize,
      uploaded: parts.filter((p) => p.size === partLength(u.size, u.partSize, p.part)).map((p) => p.part),
    };
  }

  async sign(workspaceId: string, assetId: string, parts: number[]) {
    const u = await this.find(workspaceId, assetId);
    const total = partCount(u.size, u.partSize);
    if (parts.some((p) => p > total)) throw new AppError(400, 'VALIDATION', { fields: ['parts'] });
    return Promise.all(
      parts.map(async (part) => ({
        part,
        url: await this.storage.signPart(u.key, u.uploadId, part, partLength(u.size, u.partSize, part)),
      })),
    );
  }

  /** Повторный вызов безопасен: ответ на первый мог потеряться. */
  async complete(workspaceId: string, assetId: string) {
    const asset = await this.assets.one(workspaceId, assetId);
    if (asset.status !== 'uploading') return asset;
    const u = await this.find(workspaceId, assetId);

    // Список частей берём у хранилища, словам браузера не верим.
    const parts = await this.storage.listParts(u.key, u.uploadId);
    if (parts) {
      const total = partCount(u.size, u.partSize);
      const good = new Set(parts.filter((p) => p.size === partLength(u.size, u.partSize, p.part)).map((p) => p.part));
      const missing = Array.from({ length: total }, (_, i) => i + 1).filter((p) => !good.has(p));
      if (missing.length || parts.length !== total) throw conflict('UPLOAD_INCOMPLETE', { missing: missing.slice(0, 100) });
      await this.storage.completeUpload(u.key, u.uploadId, parts);
    }
    // parts === null: прошлый вызов уже собрал файл, но не успел записать это в базу.
    if ((await this.storage.size(u.key)) !== u.size) {
      await this.db.query(`UPDATE assets SET status = 'failed', error_code = 'SIZE_MISMATCH' WHERE id = $1 AND status = 'uploading'`, [assetId]);
      return this.assets.one(workspaceId, assetId);
    }

    const jobId = await this.db.transaction(async (m) => {
      const [rows] = await m.query(`UPDATE assets SET status = 'queued' WHERE id = $1 AND status = 'uploading' RETURNING id`, [assetId]);
      if (!rows.length) return null;
      await m.query('DELETE FROM uploads WHERE asset_id = $1', [assetId]);
      return this.assets.createJob(m, workspaceId, assetId);
    });
    if (jobId) await this.queue.add(jobId);
    return this.assets.one(workspaceId, assetId);
  }

  async cancel(workspaceId: string, assetId: string): Promise<void> {
    const [rows] = await this.db.query(
      `DELETE FROM assets WHERE id = $1 AND workspace_id = $2 AND status = 'uploading' RETURNING id`,
      [assetId, workspaceId],
    );
    if (!rows.length) throw notFound();
  }

  private key(workspaceId: string, assetId: string): string {
    return `${this.storage.prefix(workspaceId, assetId)}original`;
  }

  private async find(workspaceId: string, assetId: string): Promise<UploadRow> {
    const [row] = await this.db.query(
      `SELECT a.size, u.part_size, u.provider_upload_id FROM uploads u JOIN assets a ON a.id = u.asset_id
       WHERE a.id = $1 AND a.workspace_id = $2 AND a.status = 'uploading'`,
      [assetId, workspaceId],
    );
    if (!row) throw notFound();
    return { size: Number(row.size), partSize: row.part_size, uploadId: row.provider_upload_id, key: this.key(workspaceId, assetId) };
  }
}
