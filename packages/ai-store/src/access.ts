import type { Query } from './index.js';

/** Разрешил ли этот человек отправлять материал. Воркер спрашивает перед каждым обращением к модели. */
export async function mayUseMaterial(q: Query, workspaceId: string, userId: string, version: number): Promise<boolean> {
  return (await q(`SELECT 1 FROM ai_consents WHERE workspace_id = $1 AND user_id = $2 AND scope = 'material' AND revoked_at IS NULL AND text_version = $3`, [workspaceId, userId, version])).length > 0;
}
/** Скрыл ли владелец ИИ в пространстве и какой там предел на месяц. */
export async function spaceSettings(q: Query, workspaceId: string): Promise<{ hidden: boolean; monthlyCap: number | null }> {
  const [r] = await q<{ hidden: boolean; monthly_cap: number | null }>('SELECT hidden, monthly_cap FROM ai_settings WHERE workspace_id = $1 AND user_id IS NULL', [workspaceId]);
  return { hidden: r?.hidden ?? false, monthlyCap: r?.monthly_cap ?? null };
}
/** Кто сейчас работает: сервисы отмечаются раз в 20 секунд. */
export async function serviceCan(q: Query, name: string): Promise<string[]> {
  const [r] = await q<{ can: string[] }>(`SELECT can FROM ai_services WHERE name = $1 AND seen_at > now() - interval '1 minute'`, [name]);
  return r?.can ?? [];
}
