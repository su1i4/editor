import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dbOptions } from './options.js';

const db = await new DataSource(dbOptions).initialize();
try {
  // Замок в базе: два одновременно запущенных контейнера не применят миграции дважды.
  await db.transaction(async (m) => {
    await m.query('SELECT pg_advisory_xact_lock(7201)');
    const done = await db.runMigrations({ transaction: 'each' });
    console.log(done.length ? `Применено миграций: ${done.length}` : 'База уже актуальна');
  });
} finally {
  await db.destroy();
}
