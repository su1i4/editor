import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MEDIA_QUEUE, type AssetError, type MediaJob } from '@editor/schema';
import { assetPrefix, type Storage } from '@editor/storage';
import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Pool } from 'pg';
import { processAsset, type Sink } from './pipeline.js';
import { Rejected } from './reject.js';

/** Файл, который раз за разом роняет воркер, больше не берём. */
const MAX_STARTS = 5;
const HEARTBEAT_MS = 30_000;

type Row = { asset_id: string; workspace_id: string; size: string; attempts: number };
/** Файл удалили, пока он обрабатывался. */
class Gone extends Error {}

export type MediaWorkerOptions = {
  db: Pool;
  storage: Storage;
  redisUrl: string;
  concurrency: number;
  log?: (line: string) => void;
};

export function startMediaWorker(o: MediaWorkerOptions) {
  const { db, storage } = o;
  const log = o.log ?? console.log;
  const shutdown = new AbortController();

  async function handle(job: Job<MediaJob>, token?: string): Promise<void> {
    const { jobId } = job.data;
    // Повторная доставка готовой задачи ничего не делает.
    const claimed = await db.query<Row>(
      `UPDATE jobs j SET status = 'running', attempts = attempts + 1, progress = 0, updated_at = now()
       FROM assets a WHERE j.id = $1 AND j.status IN ('queued', 'running') AND a.id = j.ref_id
       RETURNING a.id AS asset_id, a.workspace_id, a.size, j.attempts`,
      [jobId],
    );
    const row = claimed.rows[0];
    if (!row) return;
    if (row.attempts > MAX_STARTS) return fail(jobId, row.asset_id, 'PROCESSING_FAILED');

    const started = Date.now();
    const prefix = assetPrefix(row.workspace_id, row.asset_id);
    const dir = await mkdtemp(path.join(tmpdir(), 'editor-media-'));
    let progress = 0;
    let saved = 0;
    const beat = () =>
      db.query('UPDATE jobs SET progress = $2, updated_at = now() WHERE id = $1', [jobId, progress]).catch(() => {});
    const timer = setInterval(beat, HEARTBEAT_MS);

    const sink: Sink = {
      async described(kind, meta, sha256) {
        const r = await db.query(
          `UPDATE assets SET status = 'processing', kind = $2, meta = $3, sha256 = $4 WHERE id = $1`,
          [row.asset_id, kind, meta, sha256],
        );
        if (!r.rowCount) throw new Gone();
      },
      async derivative(kind, key, size, meta) {
        try {
          await db.query(
            `INSERT INTO asset_derivatives (asset_id, kind, storage_key, size, meta) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (asset_id, kind) DO UPDATE SET storage_key = $3, size = $4, meta = $5`,
            [row.asset_id, kind, key, size, meta],
          );
        } catch (e) {
          if ((e as { code?: string }).code === '23503') throw new Gone();
          throw e;
        }
      },
      progress(value) {
        progress = Math.max(progress, value);
        if (Date.now() - saved < 1000) return;
        saved = Date.now();
        void beat();
      },
    };

    try {
      await db.query(`UPDATE assets SET status = 'processing' WHERE id = $1`, [row.asset_id]);
      await processAsset({ storage, prefix, size: Number(row.size), dir, signal: shutdown.signal, sink });
      await db.query(
        `WITH a AS (UPDATE assets SET status = 'ready', error_code = NULL WHERE id = $2)
         UPDATE jobs SET status = 'done', progress = 1, finished_at = now(), updated_at = now() WHERE id = $1`,
        [jobId, row.asset_id],
      );
      log(`готово ${row.asset_id} за ${((Date.now() - started) / 1000).toFixed(1)} с`);
    } catch (e) {
      if (shutdown.signal.aborted) {
        // Остановка сервера не вина файла: задача возвращается в очередь и попытку не тратит.
        await db.query(`UPDATE jobs SET status = 'queued', attempts = attempts - 1, updated_at = now() WHERE id = $1`, [jobId]);
        await job.moveToDelayed(Date.now() + 1000, token);
        throw new DelayedError();
      }
      if (e instanceof Gone) {
        await storage.deletePrefix(prefix);
        return;
      }
      if (e instanceof Rejected) {
        log(`отклонён ${row.asset_id}: ${e.message}`);
        await fail(jobId, row.asset_id, e.code);
        throw new UnrecoverableError(e.code);
      }
      log(`сбой ${row.asset_id}, попытка ${job.attemptsMade + 1}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await fail(jobId, row.asset_id, 'PROCESSING_FAILED');
      throw e;
    } finally {
      clearInterval(timer);
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function fail(jobId: string, assetId: string, code: AssetError): Promise<void> {
    await db.query(
      `WITH a AS (UPDATE assets SET status = 'failed', error_code = $3 WHERE id = $2)
       UPDATE jobs SET status = 'failed', error_code = $3, finished_at = now(), updated_at = now() WHERE id = $1`,
      [jobId, assetId, code],
    );
  }

  const worker = new Worker<MediaJob>(MEDIA_QUEUE, handle, {
    connection: { url: o.redisUrl, maxRetriesPerRequest: null },
    concurrency: o.concurrency,
    // Упавший воркер не успевает ничего записать, поэтому повторов при зависании больше обычного.
    maxStalledCount: MAX_STARTS,
  });
  let lastError = '';
  worker.on('error', (e) => {
    if (e.message !== lastError) log(`очередь: ${(lastError = e.message)}`);
  });

  return {
    worker,
    async stop() {
      shutdown.abort();
      await worker.close();
    },
  };
}
