import { LIMITS, openSession, PROMPT_VERSION, resultOf, step, type Final, type State, type StepResult } from '@editor/agent';
import { charge, Embedder, mayUseMaterial, refund, serviceCan, spaceSettings, type Query } from '@editor/ai-store';
import { AGENT_QUEUE, CONSENT_VERSION, DESCRIBE_QUEUE, FRAMES_QUEUE, SHOTS_QUEUE, SPEECH_QUEUE, type RunError, type RunJob } from '@editor/schema';
import type { Storage } from '@editor/storage';
import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { describe } from './describe.js';
import { ProviderDown, type Models } from './models.js';
import { loadWorld, type RunRow } from './world.js';

export type AgentWorkerOptions = { db: Pool; storage: Storage; redisUrl: string; models: Models; concurrency?: number; log?: (line: string) => void; /** Как часто смотреть, не пора ли будить ждущих. */ sweepMs?: number };

const BEAT_MS = 1500;
/** Чистой работы на просьбу, вместе со всеми шагами. */
const WORK_MS = 60 * 60_000;
const DOWN_HOURS = 24;
const MAX_CRASHES = 4;

/** Просьбу остановили: человек, отзыв согласия, выключенный режим. Записывать больше нечего. */
class Gone extends Error {}

export function startAgentWorker(o: AgentWorkerOptions) {
  const { db, storage, models } = o;
  const log = o.log ?? console.log;
  const shutdown = new AbortController();
  const wrap = (c: Pool | PoolClient): Query => async (sql, params) => (await c.query(sql, params)).rows as never;
  const q = wrap(db);
  const embedder = new Embedder(o.redisUrl, async () => (await serviceCan(q, 'search')).length > 0);
  const connection = { url: o.redisUrl, maxRetriesPerRequest: null };
  const quick = { connection: { url: o.redisUrl, enableOfflineQueue: false, maxRetriesPerRequest: 1 } };
  const queues = Object.fromEntries([AGENT_QUEUE, SPEECH_QUEUE, SHOTS_QUEUE, FRAMES_QUEUE].map((n) => { const x = new Queue(n, quick); x.on('error', () => {}); return [n, x]; })) as Record<string, Queue>;
  /** Redis молчит: задачу подберёт сверка api. */
  const add = (name: string, payload: object, jobId: string, attempts: number) => queues[name]!.add(name, payload, { jobId, attempts, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: true, removeOnFail: true }).then(() => {}, (e: unknown) => log(`очередь ${name}: ${String(e)}`));
  const wake = (id: string) => add(AGENT_QUEUE, { runId: id }, `${id}-${Date.now()}`, 3);

  async function tx<T>(f: (q: Query) => Promise<T>): Promise<T> {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      const r = await f(wrap(c));
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { c.release(); }
  }

  async function handle(runId: string): Promise<void> {
    // Двойную доставку отсекает база: вторая задача увидит, что строка уже занята.
    const [run] = await q<RunRow>(
      `UPDATE ai_runs SET status = 'running', attempts = attempts + 1, wait_reason = NULL, question = NULL, updated_at = now()
       WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND updated_at < now() - interval '30 seconds')) RETURNING *`, [runId]);
    if (!run) return;
    if (run.attempts > MAX_CRASHES) return fail(run.id, 'FAILED');
    const stop = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, stop.signal]);
    const beat = setInterval(() => {
      q(`UPDATE ai_runs SET updated_at = now() WHERE id = $1 AND status = 'running' RETURNING id`, [run.id]).then((r) => { if (!r.length) stop.abort(new Gone()); }, () => {});
    }, BEAT_MS);
    const started = Date.now();
    try {
      const { world, waitFor } = await loadWorld(run, { q, storage, embedder, queues: { speech: (id) => add(SPEECH_QUEUE, { jobId: id }, id, 2), shots: (id) => add(SHOTS_QUEUE, { jobId: id }, id, 2), frames: (id) => add(FRAMES_QUEUE, { taskId: id }, id, 2) } });
      if (!world.base.sequences[world.focus.sequenceId]) return await fail(run.id, 'DOCUMENT_LOST');
      const session = openSession(world, run.state as State | null, run.id, run.quality === 'careful');
      for (let number = run.steps + 1; ; number++) {
        signal.throwIfAborted();
        const denied = await deniedTo(run);
        if (denied) return await fail(run.id, denied);
        const from = new Date();
        const late = Date.now() - started > WORK_MS;
        const r = await step(session, models.think, late ? LIMITS.steps + 1 : number, signal);
        signal.throwIfAborted();
        const next = await record(run, number, session.state, r, from, session, waitFor);
        if (next === 'stop') return;
      }
    } catch (e) {
      if (shutdown.signal.aborted) {
        // Остановка сервера не вина просьбы: она продолжится с последнего записанного шага.
        await q(`UPDATE ai_runs SET status = 'queued', attempts = greatest(0, attempts - 1), updated_at = now() - interval '1 minute' WHERE id = $1 AND status = 'running'`, [run.id]);
        return;
      }
      if (e instanceof Gone || stop.signal.reason instanceof Gone) return;
      if (e instanceof ProviderDown) return await down(run, e);
      log(`просьба ${run.id}, шаг после ${run.steps}, попытка ${run.attempts}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (run.attempts >= MAX_CRASHES) return await fail(run.id, 'FAILED');
      await q(`UPDATE ai_runs SET status = 'queued', updated_at = now() WHERE id = $1 AND status = 'running'`, [run.id]);
      throw e;
    } finally { clearInterval(beat); }
  }

  /** Один шаг это одна транзакция: ответ модели, вызовы, состояние и расход пишутся вместе или не пишутся вовсе. */
  async function record(run: RunRow, number: number, state: State, r: StepResult, from: Date, session: Parameters<typeof resultOf>[0], waitFor: { jobs: string[]; frames: string[] }): Promise<'go' | 'stop'> {
    const { outcome, reply } = r;
    const final = outcome.kind === 'done' ? resultOf(session, outcome.final, run.base_version) : null;
    const status = outcome.kind === 'continue' ? 'running' : outcome.kind === 'wait' ? 'waiting' : outcome.kind === 'failed' ? 'failed' : final!.result.batch ? 'ready' : 'accepted';
    await tx(async (t) => {
      const rows = await t(
        `UPDATE ai_runs SET status = $2, state = $3, steps = steps + $4, attempts = 0, doing = $5, cost = cost + $6, wait_reason = $7, question = $8, result = $9, error_code = $10,
                versions = versions || $11::jsonb, document = CASE WHEN $2 = 'accepted' THEN NULL ELSE document END, finished_at = CASE WHEN $2 IN ('ready', 'accepted', 'failed') THEN now() END, updated_at = now()
         WHERE id = $1 AND status = 'running' RETURNING id`,
        [run.id, status, JSON.stringify(state), reply ? 1 : 0, outcome.kind === 'continue' ? outcome.doing : null, reply?.cost ?? 0, outcome.kind === 'wait' ? outcome.reason : null, outcome.kind === 'wait' && outcome.question ? JSON.stringify(outcome.question) : null,
          final ? JSON.stringify(final.result) : null, outcome.kind === 'failed' ? outcome.error : null, JSON.stringify({ prompt: PROMPT_VERSION, ...(reply ? { model: reply.model } : {}), ...(outcome.kind === 'wait' && outcome.reason === 'job' ? { jobs: waitFor.jobs, frames: waitFor.frames } : {}) })]);
      if (!rows.length) throw new Gone();
      if (reply) {
        await t('INSERT INTO ai_steps (id, run_id, number, kind, input, output, model, tokens, cost, started_at) VALUES ($1, $2, (SELECT coalesce(max(number), 0) + 1 FROM ai_steps WHERE run_id = $2), $3, $4, $5, $6, $7, $8, $9)',
          [randomUUID(), run.id, r.records[0]?.tool ?? outcome.kind, JSON.stringify({ calls: reply.calls }), JSON.stringify({ text: reply.text, results: r.records.map((x) => ({ tool: x.tool, ok: x.ok, text: x.text.slice(0, 4000) })) }), reply.model, JSON.stringify(reply.usage), reply.cost, from]);
      }
      if (final) await deliver(t, run, final, outcome as { final: Final });
      if (outcome.kind === 'failed') await refund(t, run.id);
      else if (final) await charge(t, run.id);
    });
    void number;
    return outcome.kind === 'continue' ? 'go' : 'stop';
  }

  async function deliver(t: Query, run: RunRow, { result, decisions }: ReturnType<typeof resultOf>, _o: { final: Final }): Promise<void> {
    await t('INSERT INTO ai_messages (id, thread_id, run_id, role, content) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), run.thread_id, run.id, 'assistant', result.text || result.weak.join('; ')]);
    if (!decisions.length) return;
    const refs = (run.document as { mediaRefs: Record<string, { assetId: string }> }).mediaRefs;
    for (const d of decisions) {
      await t(`INSERT INTO ai_decisions (id, run_id, project_id, asset_id, from_tick, to_tick, action, reason, alternatives) SELECT $1, $2, $3, a.id, $5, $6, $7, $8, $9 FROM assets a WHERE a.id::text = $4 AND a.workspace_id = $10`,
        [randomUUID(), run.id, run.project_id, refs[d.mediaRefId]?.assetId ?? '', d.from, d.to, d.action, d.reason, JSON.stringify(d.alternatives), run.workspace_id]);
    }
  }

  /** Права проверяем перед каждым шагом: роль, согласие и режим могли отобрать посреди работы. */
  async function deniedTo(run: RunRow): Promise<RunError | null> {
    const [[member], consent, space] = await Promise.all([
      q<{ role: string }>(`SELECT m.role FROM workspace_members m JOIN projects p ON p.id = $3 AND p.deleted_at IS NULL WHERE m.workspace_id = $1 AND m.user_id = $2`, [run.workspace_id, run.created_by, run.project_id]),
      mayUseMaterial(q, run.workspace_id, run.created_by, CONSENT_VERSION), spaceSettings(q, run.workspace_id),
    ]);
    if (!member || !['owner', 'admin', 'editor'].includes(member.role)) return 'ACCESS_LOST';
    return consent && !space.hidden ? null : 'REVOKED';
  }

  async function fail(id: string, error: RunError): Promise<void> {
    await tx(async (t) => {
      const rows = await t(`UPDATE ai_runs SET status = 'failed', error_code = $2, doing = NULL, finished_at = now(), updated_at = now() WHERE id = $1 AND status = 'running' RETURNING id`, [id, error]);
      if (rows.length) await refund(t, id);
    });
  }

  /** Поставщики молчат: ждём до суток, потом честный отказ и возврат кредитов. */
  async function down(run: RunRow, e: ProviderDown): Promise<void> {
    const since = run.versions.downSince ? new Date(run.versions.downSince) : new Date();
    const waited = (Date.now() - since.getTime()) / 60_000;
    if (e.off) return fail(run.id, 'PROVIDER_OFF');
    if (waited > DOWN_HOURS * 60) return fail(run.id, 'PROVIDER_FAILED');
    await q(`UPDATE ai_runs SET status = 'waiting', wait_reason = 'provider', doing = NULL, attempts = 0, wake_at = now() + make_interval(mins => $2), versions = versions || $3::jsonb, updated_at = now() WHERE id = $1 AND status = 'running'`,
      [run.id, Math.min(30, Math.max(1, Math.round(waited / 2))), JSON.stringify({ downSince: since.toISOString() })]);
  }

  // ---------- ждущие и сервисы ----------

  async function sweep(): Promise<void> {
    const rows = await q<{ id: string }>(
      `UPDATE ai_runs r SET status = 'queued', wait_reason = NULL, updated_at = now()
       WHERE status = 'waiting' AND ((wait_reason = 'provider' AND wake_at < now()) OR (wait_reason = 'job'
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE r.versions->'jobs' ? j.id::text AND j.status IN ('queued', 'running'))
         AND NOT EXISTS (SELECT 1 FROM ai_frames f WHERE f.run_id = r.id AND f.status = 'queued' AND f.created_at > now() - interval '10 minutes'))) RETURNING id`);
    await Promise.all(rows.map((r) => wake(r.id)));
    // Разбор сорвался или его остановили: кредиты за описания возвращаются.
    await q(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref, user_id)
             SELECT gen_random_uuid(), l.workspace_id, l.metric, 'refund', -l.amount, l.ref, l.user_id FROM usage_ledger l
             WHERE l.metric = 'ai_credits' AND l.kind = 'reserve' AND NOT EXISTS (SELECT 1 FROM usage_ledger x WHERE x.metric = l.metric AND x.ref = l.ref AND x.kind = 'refund')
               AND (EXISTS (SELECT 1 FROM jobs j WHERE j.id::text = l.ref AND j.status IN ('failed', 'canceled')) OR EXISTS (SELECT 1 FROM jobs j WHERE j.type = 'describe' AND j.input->>'paid' = l.ref AND j.status IN ('failed', 'canceled')))
             ON CONFLICT DO NOTHING`);
  }
  const alive = () => q(`INSERT INTO ai_services (name, can) VALUES ('agent', $1) ON CONFLICT (name) DO UPDATE SET can = excluded.can, seen_at = now()`, [models.can()]);
  let lastError = '';
  const quiet = (what: string) => (e: unknown) => { const m = `${what}: ${String(e)}`; if (m !== lastError) log((lastError = m)); };
  let sweeping = false;
  const timers = [setInterval(() => { if (sweeping) return; sweeping = true; sweep().catch(quiet('сверка')).finally(() => { sweeping = false; }); }, o.sweepMs ?? 2000), setInterval(() => { alive().catch(quiet('база')); }, 20_000)];
  void alive().catch(quiet('база'));

  const agent = new Worker<RunJob>(AGENT_QUEUE, (job) => handle(job.data.runId), { connection, concurrency: o.concurrency ?? 50 });
  const describer = new Worker<{ jobId: string }>(DESCRIBE_QUEUE, (job) => describe({ q, tx, storage, models, log, signal: shutdown.signal }, job.data.jobId, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)), { connection, concurrency: 2 });
  for (const w of [agent, describer]) w.on('error', quiet('очередь'));
  return {
    async stop() {
      shutdown.abort();
      timers.forEach(clearInterval);
      await Promise.all([agent.close(), describer.close()]);
      await q(`DELETE FROM ai_services WHERE name = 'agent'`).catch(() => {});
      await Promise.allSettled([embedder.close(), ...Object.values(queues).map((x) => x.close())]);
    },
  };
}
