/** Запросы к таблицам ИИ, которые нужны и api, и worker-agent. База приходит снаружи: у них разные подключения. */
export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
export * from './credits.js';
export * from './embed.js';
export * from './material.js';
export * from './access.js';
