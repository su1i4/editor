import { Storage, storageConfigFrom } from '@editor/storage';
import { Pool } from 'pg';
import { startRenderWorker } from './worker.js';

const { DATABASE_URL, REDIS_URL = 'redis://localhost:6379', RENDER_CONCURRENCY = '1', CHROME_PATH, RENDER_GPU, CHROME_SANDBOX } = process.env;
if (!DATABASE_URL) throw new Error('Не задана переменная DATABASE_URL');

const db = new Pool({ connectionString: DATABASE_URL, max: 5 });
db.on('error', (e) => console.error('база:', e.message));
const render = startRenderWorker({
  db,
  storage: new Storage(storageConfigFrom(process.env)),
  redisUrl: REDIS_URL,
  concurrency: Math.max(1, Number(RENDER_CONCURRENCY) || 1),
  browser: { ...(CHROME_PATH ? { chromePath: CHROME_PATH } : {}), gpu: RENDER_GPU === '1', sandbox: CHROME_SANDBOX !== '0' },
});
console.log(`worker-render запущен, картинку считает ${RENDER_GPU === '1' ? 'видеокарта' : 'процессор (медленно)'}`);

let stopping = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.on(s, () => {
    if (stopping) return;
    stopping = true;
    render.stop().then(() => db.end()).then(() => process.exit(0), (e: unknown) => { console.error(e); process.exit(1); });
  });
}
