import { randomUUID } from 'node:crypto';
import type { Query } from './index.js';

/**
 * Кредиты (раздел 38). Резерв при старте, списание при сдаче, возврат при сбое.
 * ref это id задачи: повтор ничего не меняет, за это отвечает уникальный индекс.
 */
export const CREDITS = 'ai_credits';
export const FREE_CREDITS = 100;

export async function creditsOf(q: Query, workspaceId: string): Promise<{ left: number; month: number }> {
  const [r] = await q<{ left: number; month: number }>(
    `SELECT coalesce(sum(amount), 0)::int AS left,
            coalesce(-sum(amount) FILTER (WHERE kind <> 'grant' AND created_at >= date_trunc('month', now())), 0)::int AS month
     FROM usage_ledger WHERE workspace_id = $1 AND metric = '${CREDITS}'`, [workspaceId]);
  return r!;
}

/** Зовите внутри транзакции, которая держит строку пространства: иначе две задачи увидят один и тот же остаток. */
export async function reserve(q: Query, o: { workspaceId: string; userId: string; ref: string; credits: number; cap: number | null }): Promise<'ok' | 'empty' | 'cap'> {
  const { left, month } = await creditsOf(q, o.workspaceId);
  if (left < o.credits) return 'empty';
  if (o.cap !== null && month + o.credits > o.cap) return 'cap';
  await q(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref, user_id) VALUES ($1, $2, '${CREDITS}', 'reserve', $3, $4, $5) ON CONFLICT DO NOTHING`, [randomUUID(), o.workspaceId, -o.credits, o.ref, o.userId]);
  return 'ok';
}
/** Задача сдана: резерв становится списанием. */
export const charge = (q: Query, ref: string) => q(`UPDATE usage_ledger SET kind = 'charge' WHERE metric = '${CREDITS}' AND ref = $1 AND kind = 'reserve'`, [ref]);
/** Сбой не стоит ничего. Уже списанное сюда не попадает. */
export const refund = (q: Query, ref: string) =>
  q(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref, user_id)
     SELECT $1, workspace_id, metric, 'refund', -amount, ref, user_id FROM usage_ledger WHERE metric = '${CREDITS}' AND ref = $2 AND kind = 'reserve' ON CONFLICT DO NOTHING`, [randomUUID(), ref]);
/** Подарок один раз на человека: в его личное пространство и только после подтверждения почты. */
export const grantFree = (q: Query, userId: string) =>
  q(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref, user_id)
     SELECT $1, w.id, '${CREDITS}', 'grant', ${FREE_CREDITS}, 'free:' || u.id, u.id FROM users u JOIN workspaces w ON w.owner_id = u.id AND w.personal
     WHERE u.id = $2 AND u.email_verified_at IS NOT NULL ON CONFLICT DO NOTHING`, [randomUUID(), userId]);

/** Сколько сервис потратил сегодня на модели, в долларах. */
export async function spentToday(q: Query): Promise<number> {
  const [r] = await q<{ usd: string }>(`SELECT (SELECT coalesce(sum(s.cost), 0) FROM ai_steps s WHERE s.finished_at >= date_trunc('day', now())) + (SELECT coalesce(sum((input->>'cost')::numeric), 0) FROM jobs WHERE type = 'describe' AND updated_at >= date_trunc('day', now())) AS usd`);
  return Number(r!.usd);
}
