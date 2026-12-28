import { Storage, storageConfigFrom } from '@editor/storage';
import { Pool } from 'pg';
import { Models } from './models.js';
import { startAgentWorker } from './worker.js';

const { DATABASE_URL, REDIS_URL = 'redis://localhost:6379', AGENT_CONCURRENCY = '50' } = process.env;
if (!DATABASE_URL) throw new Error('Не задана переменная DATABASE_URL');

// Замечания библиотеки о схемах одинаковы на каждый запрос, в журнале от них только шум.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;
const db = new Pool({ connectionString: DATABASE_URL, max: 10 });
db.on('error', (e) => console.error('база:', e.message));
const models = new Models({ env: process.env, log: console.log });
const agent = startAgentWorker({ db, storage: new Storage(storageConfigFrom(process.env)), redisUrl: REDIS_URL, models, concurrency: Math.max(1, Number(AGENT_CONCURRENCY) || 50) });
console.log(models.can().length ? `worker-agent запущен, умеет: ${models.can().join(', ')}` : 'worker-agent запущен без ключей: помощник выключен. Нужен ANTHROPIC_API_KEY, OPENAI_API_KEY или GEMINI_API_KEY');

let stopping = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.on(s, () => {
    if (stopping) return;
    stopping = true;
    // Redis или поставщик могут молчать: просьбы записаны по шагам, ждать дольше нечего.
    setTimeout(() => process.exit(1), 20_000).unref();
    agent.stop().then(() => db.end()).then(() => process.exit(0), (e: unknown) => { console.error(e); process.exit(1); });
  });
}
