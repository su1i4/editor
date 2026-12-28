import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import {
  can, CONSENT_VERSION, MEMORY_LIMIT, RUN_PRICE,
  type AiSettings, type AiState, type AiThread, type addMemorySchema, type createRunSchema, type Memory, type Role, type Run, type RunResult, type setAiModeSchema,
} from '@editor/schema';
import { creditsOf, grantFree, mayUseMaterial, refund, reserve, serviceCan, spaceSettings, spentToday, type Query } from '@editor/ai-store';
import { DataSource, type EntityManager } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, forbidden, notFound } from '../common/errors.js';
import { config } from '../config.js';
import type { ProjectEntity } from '../db/entities.js';
import { MailService } from '../mail/mail.service.js';
import { AgentQueue, StorageService } from '../media/infra.js';

type RunRow = {
  id: string; thread_id: string; status: Run['status']; wait_reason: Run['wait']; brief: { text: string }; doing: string | null; steps: number;
  question: Run['question']; result: RunResult | null; error_code: Run['error']; credits_price: number; quality: Run['quality']; created_at: Date; versions: { accepted?: Run['accepted'] };
};
const RUN = 'id, thread_id, status, wait_reason, brief, doing, steps, question, result, error_code, credits_price, quality, created_at, versions';
/** Продолжить остановленное можно месяц (AS-29). */
const RESUME_DAYS = 30;
const THREADS = 100;

/** Помощник: режим, кредиты, диалоги и просьбы. Сам ничего не монтирует, это делает worker-agent, а документ меняет вкладка. */
@Injectable()
export class AssistantService implements OnApplicationShutdown {
  private readonly log = new Logger('Assistant');
  private told = '';
  private closing = false;
  constructor(private readonly db: DataSource, private readonly queue: AgentQueue, private readonly mail: MailService, private readonly storage: StorageService) {}
  onApplicationShutdown() { this.closing = true; }

  private readonly q: Query = (sql, params) => this.db.query(sql, params);
  private in(m: EntityManager): Query { return (sql, params) => m.query(sql, params); }

  // ---------- режим и настройки ----------

  async state(p: ProjectEntity, userId: string): Promise<AiState> {
    await grantFree(this.q, userId);
    const [space, services, credits, [mine]] = await Promise.all([
      spaceSettings(this.q, p.workspaceId), serviceCan(this.q, 'agent'), creditsOf(this.q, p.workspaceId),
      this.q<{ mode: AiState['mode']; quality: AiState['quality'] }>('SELECT mode, quality FROM ai_settings WHERE workspace_id = $1 AND user_id = $2 AND project_id = $3', [p.workspaceId, userId, p.id]),
    ]);
    return {
      mode: space.hidden ? 'off' : (mine?.mode ?? 'off'), quality: mine?.quality ?? 'fast', hidden: space.hidden,
      available: services.includes('small') || services.includes('main'), vendors: services.filter((s) => s.startsWith('vendor:')).map((s) => s.slice(7)),
      credits: credits.left, monthlyCap: space.monthlyCap, spentThisMonth: credits.month,
    };
  }

  async setMode(p: ProjectEntity, userId: string, body: z.output<typeof setAiModeSchema>): Promise<AiState> {
    await this.q(
      `INSERT INTO ai_settings (workspace_id, user_id, project_id, mode, quality, updated_by) VALUES ($1, $2, $3, $4, $5, $2)
       ON CONFLICT (workspace_id, user_id, project_id) DO UPDATE SET mode = coalesce($4, ai_settings.mode), quality = coalesce($5, ai_settings.quality), updated_by = $2, updated_at = now()`,
      [p.workspaceId, userId, p.id, body.mode ?? null, body.quality ?? null]);
    // AS-04. «Без ИИ» останавливает всё, что помощник ещё делает.
    if (body.mode === 'off') await this.stop('project_id = $1 AND created_by = $2', [p.id, userId]);
    return this.state(p, userId);
  }

  async settings(workspaceId: string): Promise<AiSettings> { return spaceSettings(this.q, workspaceId); }
  async saveSettings(workspaceId: string, userId: string, s: AiSettings): Promise<AiSettings> {
    await this.q(
      `INSERT INTO ai_settings (workspace_id, hidden, monthly_cap, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, user_id, project_id) DO UPDATE SET hidden = $2, monthly_cap = $3, updated_by = $4, updated_at = now()`, [workspaceId, s.hidden, s.monthlyCap, userId]);
    if (s.hidden) await this.stop('workspace_id = $1', [workspaceId]);
    return this.settings(workspaceId);
  }

  /** Останавливает открытые просьбы и возвращает за них кредиты. Воркер увидит перемену статуса и бросит работу. */
  async stop(where: string, params: unknown[]): Promise<void> {
    await this.db.transaction(async (m) => {
      const [rows]: [{ id: string }[]] = await m.query(`UPDATE ai_runs SET status = 'canceled', wait_reason = NULL, question = NULL, doing = NULL, finished_at = now(), updated_at = now() WHERE ${where} AND status IN ('queued', 'running', 'waiting') RETURNING id`, params);
      for (const r of rows) await refund(this.in(m), r.id);
    });
  }

  // ---------- правила на будущее ----------

  async memory(workspaceId: string, userId: string): Promise<(Memory & { projectId: string | null })[]> {
    const rows = await this.q<{ id: string; scope: Memory['scope']; text: string; project_id: string | null; created_at: Date }>(
      `SELECT id, scope, text, project_id, created_at FROM ai_memory WHERE workspace_id = $1 AND (scope <> 'user' OR created_by = $2) ORDER BY created_at`, [workspaceId, userId]);
    return rows.map((r) => ({ id: r.id, scope: r.scope, text: r.text, projectId: r.project_id, createdAt: r.created_at.toISOString() }));
  }
  /** Сюда попадает только то, что человек подтвердил сам: из речи и текста в кадре правило не возьмётся. */
  async remember(workspaceId: string, userId: string, role: Role, body: z.output<typeof addMemorySchema>) {
    if (body.scope === 'workspace' && !can(role, 'manage')) throw forbidden();
    const projectId = body.scope === 'project' ? body.projectId! : null;
    if (projectId && !(await this.q('SELECT 1 FROM projects WHERE id = $1 AND workspace_id = $2', [projectId, workspaceId])).length) throw notFound();
    const [r] = await this.q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_memory WHERE workspace_id = $1 AND scope = $2 AND project_id IS NOT DISTINCT FROM $3::uuid AND ($2 <> 'user' OR created_by = $4)`, [workspaceId, body.scope, projectId, userId]);
    if (r!.n >= MEMORY_LIMIT) throw conflict('TOO_MANY', { limit: MEMORY_LIMIT });
    await this.q('INSERT INTO ai_memory (id, scope, workspace_id, project_id, text, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [uuid(), body.scope, workspaceId, projectId, body.text, userId]);
    return this.memory(workspaceId, userId);
  }
  async forget(workspaceId: string, userId: string, role: Role, id: string): Promise<void> {
    const [rows] = await this.db.query(`DELETE FROM ai_memory WHERE id = $1 AND workspace_id = $2 AND (created_by = $3 OR (scope <> 'user' AND $4)) RETURNING id`, [id, workspaceId, userId, can(role, 'manage')]);
    if (!rows.length) throw notFound();
  }

  // ---------- диалоги ----------

  async threads(projectId: string, userId: string): Promise<AiThread[]> {
    const rows = await this.q<{ id: string; title: string; created_at: Date }>('SELECT id, title, created_at FROM ai_threads WHERE project_id = $1 AND created_by = $2 ORDER BY created_at DESC LIMIT $3', [projectId, userId, THREADS]);
    return rows.map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at.toISOString() }));
  }
  /** Диалог виден только тому, кто его ведёт. */
  async runs(projectId: string, userId: string, threadId: string): Promise<Run[]> {
    await this.thread(projectId, userId, threadId);
    return (await this.q<RunRow>(`SELECT ${RUN} FROM (SELECT * FROM ai_runs WHERE thread_id = $1 ORDER BY created_at DESC LIMIT 200) r ORDER BY created_at`, [threadId])).map(toRun);
  }
  private async thread(projectId: string, userId: string, id: string): Promise<void> {
    if (!(await this.q('SELECT 1 FROM ai_threads WHERE id = $1 AND project_id = $2 AND created_by = $3', [id, projectId, userId])).length) throw notFound();
  }

  // ---------- просьбы ----------

  async create(p: ProjectEntity, userId: string, body: z.output<typeof createRunSchema>): Promise<Run> {
    if (p.deletedAt) throw conflict('PROJECT_IN_TRASH');
    const known = await this.find(p.id, userId, body.id);
    if (known) return known;
    await this.allowed(p, userId, body.quality === 'careful' ? 'main' : 'small');
    if (body.credits !== RUN_PRICE[body.quality]) throw conflict('PRICE_CHANGED', { credits: RUN_PRICE[body.quality] });
    const { monthlyCap } = await spaceSettings(this.q, p.workspaceId);
    await this.db.transaction(async (m) => {
      const q = this.in(m);
      await q('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [p.workspaceId]);
      if ((await q(`SELECT 1 FROM ai_runs WHERE project_id = $1 AND created_by = $2 AND status IN ('queued', 'running', 'waiting') AND id <> $3`, [p.id, userId, body.id])).length) throw conflict('RUN_BUSY');
      const [snapshot] = await q<{ data: unknown }>('SELECT data FROM doc_snapshots WHERE project_id = $1 AND seq = $2', [p.id, body.baseVersion]);
      if (!snapshot) throw conflict('DOCUMENT_STALE');
      await q('INSERT INTO ai_threads (id, project_id, created_by, title) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [body.threadId, p.id, userId, body.text.slice(0, 80)]);
      if (!(await q('SELECT 1 FROM ai_threads WHERE id = $1 AND project_id = $2 AND created_by = $3', [body.threadId, p.id, userId])).length) throw notFound();
      const inserted = await q(
        `INSERT INTO ai_runs (id, thread_id, project_id, workspace_id, created_by, mode, quality, recipe, brief, document, base_version, credits_price)
         VALUES ($1, $2, $3, $4, $5, 'assist', $6, 'RC-00', $7, $8, $9, $10) ON CONFLICT DO NOTHING RETURNING id`,
        [body.id, body.threadId, p.id, p.workspaceId, userId, body.quality, JSON.stringify({ text: body.text, focus: body.focus }), JSON.stringify(snapshot.data), body.baseVersion, body.credits]);
      if (!inserted.length) return;
      await this.pay(q, { workspaceId: p.workspaceId, userId, ref: body.id, credits: body.credits, cap: monthlyCap });
      await q('INSERT INTO ai_messages (id, thread_id, run_id, role, content) VALUES ($1, $2, $3, $4, $5)', [uuid(), body.threadId, body.id, 'user', body.text]);
    });
    await this.queue.add(body.id);
    return (await this.find(p.id, userId, body.id)) ?? Promise.reject(notFound());
  }

  /** Режим включён, согласие дано, сервис жив, дневной предел не выбран. */
  private async allowed(p: ProjectEntity, userId: string, role: string): Promise<void> {
    const [space, [mine], can, spent] = await Promise.all([
      spaceSettings(this.q, p.workspaceId), this.q<{ mode: string }>('SELECT mode FROM ai_settings WHERE workspace_id = $1 AND user_id = $2 AND project_id = $3', [p.workspaceId, userId, p.id]),
      serviceCan(this.q, 'agent'), spentToday(this.q),
    ]);
    if (space.hidden || (mine?.mode ?? 'off') === 'off') throw conflict('AI_OFF');
    if (!(await mayUseMaterial(this.q, p.workspaceId, userId, CONSENT_VERSION))) throw new AppError(403, 'CONSENT_REQUIRED', { scope: 'material' });
    if (!can.includes(role)) throw conflict('AI_DISABLED');
    this.watchSpending(spent);
    if (spent >= config.AI_DAILY_STOP_USD) throw conflict('AI_LIMIT');
  }

  private async pay(q: Query, o: Parameters<typeof reserve>[1]): Promise<void> {
    const r = await reserve(q, o);
    if (r !== 'ok') { const { left, month } = await creditsOf(q, o.workspaceId); throw new AppError(402, 'CREDITS_EXHAUSTED', { need: o.credits, left, month, cap: r === 'cap' ? o.cap : null }); }
  }

  /** 80% дневного предела: одно письмо и одно сообщение в день. */
  private watchSpending(spent: number): void {
    const today = new Date().toISOString().slice(0, 10);
    if (spent < config.AI_DAILY_STOP_USD * 0.8 || this.told === today) return;
    this.told = today;
    const text = `На модели ИИ за сегодня ушло $${spent.toFixed(2)} из $${config.AI_DAILY_STOP_USD}. На пределе новые просьбы остановятся до завтра.`;
    this.log.warn(text);
    const failed = (e: unknown) => this.log.error('Предупреждение о расходе не ушло', String(e).replace(config.TELEGRAM_BOT_TOKEN ?? '\0', '…'));
    if (config.AI_ALERT_EMAIL) this.mail.deliver({ to: config.AI_ALERT_EMAIL, subject: 'Расход на ИИ: 80% дневного предела', text }).catch(failed);
    if (config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID) {
      fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: config.TELEGRAM_CHAT_ID, text }), signal: AbortSignal.timeout(10_000) })
        .then((r) => { if (!r.ok) throw new Error(`Telegram ответил ${r.status}`); }).catch(failed);
    }
  }

  private async find(projectId: string, userId: string, id: string): Promise<Run | null> {
    const [r] = await this.q<RunRow>(`SELECT ${RUN} FROM ai_runs WHERE id = $1 AND project_id = $2 AND created_by = $3`, [id, projectId, userId]);
    return r ? toRun(r) : null;
  }
  async run(projectId: string, userId: string, id: string): Promise<Run> { return (await this.find(projectId, userId, id)) ?? Promise.reject(notFound()); }

  /** Ответ на вопрос. Его видит только та задача, которая спросила. */
  async answer(projectId: string, userId: string, id: string, text: string): Promise<Run> {
    await this.run(projectId, userId, id);
    const [rows] = await this.db.query(
      `UPDATE ai_runs SET status = 'queued', wait_reason = NULL, question = NULL, state = jsonb_set(state, '{answer}', to_jsonb($2::text)), updated_at = now() WHERE id = $1 AND status = 'waiting' AND wait_reason = 'question' RETURNING id`, [id, text]);
    if (!rows.length) throw conflict('RUN_BUSY');
    await this.queue.add(id);
    return this.run(projectId, userId, id);
  }

  /** Согласие на большую цену. Доплачивается разница. */
  async approve(p: ProjectEntity, userId: string, id: string): Promise<Run> {
    await this.run(p.id, userId, id);
    await this.allowed(p, userId, 'main');
    const { monthlyCap } = await spaceSettings(this.q, p.workspaceId);
    await this.db.transaction(async (m) => {
      const q = this.in(m);
      await q('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [p.workspaceId]);
      const [r] = await q<{ credits_price: number }>(`SELECT credits_price FROM ai_runs WHERE id = $1 AND status = 'waiting' AND wait_reason = 'price' FOR UPDATE`, [id]);
      if (!r) throw conflict('RUN_BUSY');
      await refund(q, id);
      await q(`UPDATE usage_ledger SET ref = $1 || ':fast' WHERE ref = $1`, [id]);
      await this.pay(q, { workspaceId: p.workspaceId, userId, ref: id, credits: RUN_PRICE.careful, cap: monthlyCap });
      await q(`UPDATE ai_runs SET status = 'queued', wait_reason = NULL, question = NULL, quality = 'careful', credits_price = $2, state = jsonb_set(state, '{answer}', '"yes"'), updated_at = now() WHERE id = $1`, [id, RUN_PRICE.careful]);
    });
    await this.queue.add(id);
    return this.run(p.id, userId, id);
  }

  async cancel(projectId: string, userId: string, id: string): Promise<Run> {
    await this.run(projectId, userId, id);
    await this.stop('id = $1', [id]);
    return this.run(projectId, userId, id);
  }

  /**
   * «Продолжай, где остановился». Берём свежий документ: прежние правки повторятся поверх него.
   * Принятую, но не вставшую из-за чужой правки задачу пересчитываем один раз и бесплатно.
   */
  async resume(p: ProjectEntity, userId: string, id: string, baseVersion: number): Promise<Run> {
    const run = await this.run(p.id, userId, id);
    await this.allowed(p, userId, run.quality === 'careful' ? 'main' : 'small');
    const { monthlyCap } = await spaceSettings(this.q, p.workspaceId);
    await this.db.transaction(async (m) => {
      const q = this.in(m);
      await q('SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE', [p.workspaceId]);
      if ((await q(`SELECT 1 FROM ai_runs WHERE project_id = $1 AND created_by = $2 AND status IN ('queued', 'running', 'waiting')`, [p.id, userId])).length) throw conflict('RUN_BUSY');
      const [r] = await q<{ status: string; attempts: number }>(`SELECT status, attempts FROM ai_runs WHERE id = $1 AND created_at > now() - make_interval(days => ${RESUME_DAYS}) AND (status IN ('canceled', 'failed') OR (status = 'accepted' AND NOT (versions ? 'redone'))) FOR UPDATE`, [id]);
      if (!r) throw conflict('RUN_BUSY');
      const [snapshot] = await q<{ data: unknown }>('SELECT data FROM doc_snapshots WHERE project_id = $1 AND seq = $2', [p.id, baseVersion]);
      if (!snapshot) throw conflict('DOCUMENT_STALE');
      if (r.status !== 'accepted') {
        await q(`UPDATE usage_ledger SET ref = $1 || ':' || left(id::text, 8) WHERE ref = $1`, [id]);
        await this.pay(q, { workspaceId: p.workspaceId, userId, ref: id, credits: run.credits, cap: monthlyCap });
      }
      await q(`UPDATE ai_runs SET status = 'queued', attempts = 0, error_code = NULL, result = NULL, finished_at = NULL, document = $2, base_version = $3, versions = versions || $4::jsonb, updated_at = now() WHERE id = $1`,
        [id, JSON.stringify(snapshot.data), baseVersion, r.status === 'accepted' ? '{"redone": true}' : '{}']);
    });
    await this.queue.add(id);
    return this.run(p.id, userId, id);
  }

  /** Пачка отдаётся один раз: две вкладки одну правку дважды не применят. */
  async accept(projectId: string, userId: string, id: string, how: 'here' | 'version' | 'no'): Promise<Run> {
    await this.run(projectId, userId, id);
    const [rows] = await this.db.query(`UPDATE ai_runs SET status = 'accepted', versions = versions || jsonb_build_object('accepted', $2::text), updated_at = now() WHERE id = $1 AND status = 'ready' RETURNING id`, [id, how]);
    if (!rows.length) throw conflict('RUN_BUSY');
    return this.run(projectId, userId, id);
  }

  /** Содержимое шагов живёт 30 дней, итог остаётся. */
  async cleanup(): Promise<void> {
    if (this.closing) return;
    await this.q(`UPDATE ai_steps SET input = NULL, output = NULL WHERE finished_at < now() - interval '30 days' AND (input IS NOT NULL OR output IS NOT NULL)`);
    await this.q(`UPDATE ai_runs SET state = NULL, document = NULL WHERE created_at < now() - interval '30 days' AND state IS NOT NULL AND status NOT IN ('queued', 'running', 'waiting')`);
    // Кадры таймлайна нужны помощнику минуты.
    for (const r of await this.q<{ run_id: string; workspace_id: string }>(`SELECT DISTINCT f.run_id, r.workspace_id FROM ai_frames f JOIN ai_runs r ON r.id = f.run_id WHERE f.created_at < now() - interval '1 day'`)) {
      await this.storage.deletePrefix(`runs/${r.workspace_id}/${r.run_id}/`);
      await this.q('DELETE FROM ai_frames WHERE run_id = $1', [r.run_id]);
    }
  }
}

const toRun = (r: RunRow): Run => ({
  id: r.id, threadId: r.thread_id, status: r.status, wait: r.wait_reason, text: r.brief.text, doing: r.doing, steps: r.steps, question: r.question, result: r.result,
  error: r.status === 'failed' ? (r.error_code ?? 'FAILED') : null, credits: r.credits_price, quality: r.quality, createdAt: r.created_at.toISOString(),
  accepted: r.status === 'accepted' ? (r.versions.accepted ?? null) : null,
});
