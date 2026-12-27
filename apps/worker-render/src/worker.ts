import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { catalogFile, colorFix, EXPORT_FORMATS, FONT_COMMIT, loadDocument, RENDER_QUEUE, resolveExport, type AssetMeta, type ExportError, type ExportSettings, type RenderJob } from '@editor/schema';
import { catalogFont, exportPrefix, fontPrefix, type Storage } from '@editor/storage';
import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Pool } from 'pg';
import type { BrowserOptions } from './browser.js';
import { render, RenderRejected } from './render.js';

const MAX_STARTS = 4;
const BEAT_MS = 2000;
const LIMIT_MS = 12 * 3600_000;

type Row = {
  id: string; workspace_id: string; document: unknown; settings: ExportSettings; sequence_id: string; range_from: string; range_to: string; attempts: number;
};
/** Пользователь отменил экспорт или удалил проект. */
class Canceled extends Error {}

export type RenderWorkerOptions = { db: Pool; storage: Storage; redisUrl: string; concurrency: number; browser: BrowserOptions; log?: (line: string) => void };

export function startRenderWorker(o: RenderWorkerOptions) {
  const { db, storage } = o;
  const log = o.log ?? console.log;
  const shutdown = new AbortController();

  async function handle(job: Job<RenderJob>, token?: string): Promise<void> {
    const { exportId } = job.data;
    const { rows: [row] } = await db.query<Row>(
      `UPDATE exports SET status = 'running', attempts = attempts + 1, progress = 0, updated_at = now()
       WHERE id = $1 AND runner = 'server' AND status IN ('queued', 'running')
       RETURNING id, workspace_id, document, settings, sequence_id, range_from, range_to, attempts`,
      [exportId],
    );
    if (!row) return;
    if (row.attempts > MAX_STARTS) return fail(row.id, 'RENDER_FAILED');

    const stop = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, stop.signal]);
    const limit = setTimeout(() => stop.abort(new Error('рендер дольше 12 часов')), LIMIT_MS);
    let progress = 0;
    const beat = setInterval(() => {
      db.query(`UPDATE exports SET progress = $2, updated_at = now() WHERE id = $1 AND status = 'running' RETURNING id`, [row.id, progress])
        .then((r) => { if (!r.rowCount) stop.abort(new Canceled()); }, () => {});
    }, BEAT_MS);
    const dir = await mkdtemp(path.join(tmpdir(), 'editor-render-'));
    const started = Date.now();

    try {
      const document = loadDocument(row.document);
      const sequence = document.sequences[row.sequence_id];
      if (!sequence) throw new RenderRejected('RENDER_FAILED', 'секвенции нет в документе');
      const settings = resolveExport(row.settings, sequence);

      // Берём только файлы этого пространства, что бы ни было написано в документе.
      const refs = Object.values(document.mediaRefs);
      const { rows: files } = await db.query<{ id: string; mezzanine: string | null; meta: AssetMeta | null }>(
        `SELECT a.id, a.meta, (SELECT storage_key FROM asset_derivatives d WHERE d.asset_id = a.id AND d.kind = 'mezzanine') AS mezzanine
         FROM assets a WHERE a.workspace_id = $1 AND a.id::text = ANY($2) AND a.status <> 'uploading'`,
        [row.workspace_id, refs.map((r) => r.assetId)],
      );
      const keys = new Map(files.map((a) => [a.id, a.mezzanine ?? `assets/${row.workspace_id}/${a.id}/original`]));
      const known = refs.filter((r) => keys.has(r.assetId));

      // Удалённая таблица цвета не повод терять ролик: эффект без неё ничего не меняет.
      const wanted = [...new Set(Object.values(sequence.items).flatMap((i) => i.effects.filter((e) => e.type === 'lut').map((e) => String(e.params.lut?.value ?? ''))))];
      const { rows: luts } = await db.query<{ id: string }>('SELECT id FROM luts WHERE workspace_id = $1 AND id::text = ANY($2)', [row.workspace_id, wanted]);

      const file = await render({
        luts: luts.map((l) => l.id),
        lut: async (id) => (await db.query<{ cube: string }>('SELECT cube FROM luts WHERE workspace_id = $1 AND id::text = $2', [row.workspace_id, id])).rows[0]?.cube ?? null,
        font: async (key) => {
          const file = catalogFile(key);
          if (file) return catalogFont(storage, file, FONT_COMMIT).catch((e: unknown) => { throw new RenderRejected('FONT_MISSING', String(e)); });
          const { rows } = await db.query('SELECT id FROM fonts WHERE workspace_id = $1 AND id::text = $2', [row.workspace_id, key.slice(2)]);
          return rows.length ? storage.bytes(`${fontPrefix(row.workspace_id, key.slice(2))}font`) : null;
        },
        document, sequenceId: row.sequence_id, from: Number(row.range_from), to: Number(row.range_to), settings, dir, signal, log: (line) => log(`экспорт ${row.id}: ${line}`), browser: o.browser,
        sources: Object.fromEntries(known.map((r) => {
          const color = colorFix(files.find((a) => a.id === r.assetId)?.meta?.video, r.interpretation.colorSpace);
          return [r.id, { image: r.kind === 'image', ...(color ? { color } : {}) }];
        })),
        sourceUrl: async (id) => {
          const key = keys.get(document.mediaRefs[id]?.assetId ?? '');
          return key ? storage.signInternal(key) : null;
        },
        onProgress: (v) => (progress = Math.max(progress, v)),
      });
      const key = `${exportPrefix(row.workspace_id, row.id)}file`;
      const size = await storage.uploadFile(key, file, EXPORT_FORMATS[settings.format].mime);
      const saved = await db.query(
        `UPDATE exports SET status = 'done', progress = 1, storage_key = $2, size = $3, document = NULL, error_code = NULL, finished_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'running'`,
        [row.id, key, size],
      );
      if (!saved.rowCount) throw new Canceled();
      log(`экспорт ${row.id} готов за ${((Date.now() - started) / 1000).toFixed(0)} с`);
    } catch (e) {
      if (shutdown.signal.aborted) {
        // Остановка сервера не вина ролика: он возвращается в очередь и попытку не тратит.
        await db.query(`UPDATE exports SET status = 'queued', attempts = attempts - 1, updated_at = now() WHERE id = $1 AND status = 'running'`, [row.id]);
        await job.moveToDelayed(Date.now() + 1000, token);
        throw new DelayedError();
      }
      if (e instanceof Canceled || stop.signal.reason instanceof Canceled) {
        await storage.deletePrefix(exportPrefix(row.workspace_id, row.id));
        return;
      }
      log(`экспорт ${row.id}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (e instanceof RenderRejected || stop.signal.aborted) {
        await fail(row.id, e instanceof RenderRejected ? e.code : 'RENDER_FAILED');
        throw new UnrecoverableError(String(e));
      }
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await fail(row.id, 'RENDER_FAILED');
      throw e;
    } finally {
      clearInterval(beat);
      clearTimeout(limit);
      await rm(dir, { recursive: true, force: true });
    }
  }

  const fail = async (id: string, code: ExportError): Promise<void> => {
    await db.query(
      `UPDATE exports SET status = 'failed', error_code = $2, document = NULL, finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'running'`,
      [id, code],
    );
  };

  const worker = new Worker<RenderJob>(RENDER_QUEUE, handle, {
    connection: { url: o.redisUrl, maxRetriesPerRequest: null }, concurrency: o.concurrency, maxStalledCount: MAX_STARTS,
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
