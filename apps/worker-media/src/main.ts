import { Storage, storageConfigFrom } from '@editor/storage';
import { Pool } from 'pg';
import { startMediaWorker } from './worker.js';

const { DATABASE_URL, REDIS_URL = 'redis://localhost:6379', MEDIA_CONCURRENCY = '1' } = process.env;
if (!DATABASE_URL) throw new Error('Не задана переменная DATABASE_URL');

const db = new Pool({ connectionString: DATABASE_URL, max: 5 });
db.on('error', (e) => console.error('база:', e.message));
const media = startMediaWorker({
  db,
  storage: new Storage(storageConfigFrom(process.env)),
  redisUrl: REDIS_URL,
  concurrency: Math.max(1, Number(MEDIA_CONCURRENCY) || 1),
});
console.log('worker-media запущен');

let stopping = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) {
  process.on(s, () => {
    if (stopping) return;
    stopping = true;
    media.stop().then(() => db.end()).then(() => process.exit(0), (e: unknown) => { console.error(e); process.exit(1); });
  });
}
