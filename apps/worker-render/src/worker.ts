import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { catalogFile, colorFix, EXPORT_FORMATS, FONT_COMMIT, FRAMES_QUEUE, loadDocument, RENDER_QUEUE, resolveExport, type AssetMeta, type ExportError, type ExportSettings, type FramesJob, type ProjectDoc, type RenderJob } from '@editor/schema';
import { catalogFont, exportPrefix, fontPrefix, type Storage } from '@editor/storage';
import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Pool } from 'pg';
import type { BrowserOptions } from './browser.js';
import { render, RenderRejected, renderStills } from './render.js';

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

  /** Файлы, таблицы цвета и шрифты секвенции. Только этого пространства, что бы ни было написано в документе. proxy: для кадров помощнику, им хватает 720p. */
  async function inputsOf(document: ProjectDoc, sequenceId: string, workspaceId: string, proxy: boolean) {
    const sequence = document.sequences[sequenceId]!;
    const refs = Object.values(document.mediaRefs);
    const { rows: files } = await db.query<{ id: string; mezzanine: string | null; proxy: string | null; meta: AssetMeta | null }>(
      `SELECT a.id, a.meta, (SELECT storage_key FROM asset_derivatives d WHERE d.asset_id = a.id AND d.kind = 'mezzanine') AS mezzanine, (SELECT storage_key FROM asset_derivatives d WHERE d.asset_id = a.id AND d.kind = 'proxy') AS proxy
       FROM assets a WHERE a.workspace_id = $1 AND a.id::text = ANY($2) AND a.status <> 'uploading'`,
      [workspaceId, refs.map((r) => r.assetId)],
    );
    const keys = new Map(files.map((a) => [a.id, (proxy ? a.proxy : null) ?? a.mezzanine ?? `assets/${workspaceId}/${a.id}/original`]));
    // Удалённая таблица цвета не повод терять ролик: эффект без неё ничего не меняет.
    const wanted = [...new Set(Object.values(sequence.items).flatMap((i) => i.effects.filter((e) => e.type === 'lut').map((e) => String(e.params.lut?.value ?? ''))))];
    const { rows: luts } = await db.query<{ id: string }>('SELECT id FROM luts WHERE workspace_id = $1 AND id::text = ANY($2)', [workspaceId, wanted]);
    return {
      luts: luts.map((l) => l.id),
      lut: async (id: string) => (await db.query<{ cube: string }>('SELECT cube FROM luts WHERE workspace_id = $1 AND id::text = $2', [workspaceId, id])).rows[0]?.cube ?? null,
      font: async (key: string) => {
        const file = catalogFile(key);
        if (file) return catalogFont(storage, file, FONT_COMMIT).catch((e: unknown) => { throw new RenderRejected('FONT_MISSING', String(e)); });
        const { rows } = await db.query('SELECT id FROM fonts WHERE workspace_id = $1 AND id::text = $2', [workspaceId, key.slice(2)]);
        return rows.length ? storage.bytes(`${fontPrefix(workspaceId, key.slice(2))}font`) : null;
      },
      sources: Object.fromEntries(refs.filter((r) => keys.has(r.assetId)).map((r) => {
        const color = colorFix(files.find((a) => a.id === r.assetId)?.meta?.video, r.interpretation.colorSpace);
        return [r.id, { image: r.kind === 'image', ...(color ? { color } : {}) }];
      })),
      sourceUrl: async (id: string) => { const key = keys.get(document.mediaRefs[id]?.assetId ?? ''); return key ? storage.signInternal(key) : null; },
    };
  }

  /** Кадры таймлайна для помощника. Не вышло: помощник обойдётся словами, поэтому повторов нет. */
  async function stills(job: Job<FramesJob>): Promise<void> {
    const { rows: [row] } = await db.query<{ id: string; run_id: string; workspace_id: string; sequence_id: string; document: unknown; ticks: number[] }>(
      `SELECT f.id, f.run_id, r.workspace_id, f.sequence_id, f.document, f.ticks FROM ai_frames f JOIN ai_runs r ON r.id = f.run_id WHERE f.id = $1 AND f.status = 'queued' AND r.status = 'waiting'`, [job.data.taskId]);
    if (!row) return;
    const dir = await mkdtemp(path.join(tmpdir(), 'editor-frames-'));
    try {
      const document = loadDocument(row.document);
      if (!document.sequences[row.sequence_id]) throw new Error('секвенции нет в документе');
      const files = await renderStills({ ...(await inputsOf(document, row.sequence_id, row.workspace_id, true)), document, sequenceId: row.sequence_id, ticks: row.ticks, dir, browser: o.browser, signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(10 * 60_000)]) });
      const keys = files.map((_, n) => `runs/${row.workspace_id}/${row.run_id}/${row.id}-${n}.jpg`);
      await Promise.all(files.map((f, n) => storage.uploadFile(keys[n]!, f, 'image/jpeg')));
      await db.query(`UPDATE ai_frames SET status = 'done', keys = $2, document = NULL WHERE id = $1`, [row.id, JSON.stringify(keys)]);
    } catch (e) {
      if (shutdown.signal.aborted) throw e;
      log(`кадры ${row.id}: ${e instanceof Error ? e.message : String(e)}`);
      await db.query(`UPDATE ai_frames SET status = 'failed', document = NULL WHERE id = $1`, [row.id]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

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

      const inputs = await inputsOf(document, row.sequence_id, row.workspace_id, false);
      const file = await render({
        ...inputs,
        document, sequenceId: row.sequence_id, from: Number(row.range_from), to: Number(row.range_to), settings, dir, signal, log: (line) => log(`экспорт ${row.id}: ${line}`), browser: o.browser,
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
  // Своя очередь: длинный экспорт не заставляет помощника ждать.
  const framer = new Worker<FramesJob>(FRAMES_QUEUE, stills, { connection: { url: o.redisUrl, maxRetriesPerRequest: null }, concurrency: 1 });
  let lastError = '';
  for (const w of [worker, framer]) {
    w.on('error', (e) => {
      if (e.message !== lastError) log(`очередь: ${(lastError = e.message)}`);
    });
  }
  const alive = () => db.query(`INSERT INTO ai_services (name, can) VALUES ('frames', '{}') ON CONFLICT (name) DO UPDATE SET seen_at = now()`).then(() => {}, () => {});
  void alive();
  const pulse = setInterval(() => void alive(), 20_000);
  return {
    worker,
    async stop() {
      shutdown.abort();
      clearInterval(pulse);
      await Promise.all([worker.close(), framer.close()]);
    },
  };
}
