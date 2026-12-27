// Первым: он задаёт переменные окружения до загрузки кода api.
import { boot, Client, signUp, stop } from './helpers.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { partLength } from '@editor/schema';
import { DataSource } from 'typeorm';
import { CleanupService } from '../src/cleanup.service.js';
import { MediaQueue, StorageService } from '../src/media/infra.js';

const MB = 1024 * 1024;
let app: NestExpressApplication;
let storage: StorageService;
before(async () => {
  app = await boot();
  storage = app.get(StorageService);
  await storage.setup(['http://localhost:3000']);
});
after(() => stop());

const sql = (q: string, p: unknown[] = []) => app.get(DataSource).query(q, p);
let n = 0;
const print = () => (++n).toString(16).padStart(64, '0');
const begin = (c: Client, size: number, fingerprint = print(), extra = {}) =>
  c.post(`/workspaces/${c.workspaceId}/uploads`, { name: 'Ролик 🎬.mp4', size, fingerprint, ...extra });

async function send(c: Client, id: string, size: number, partSize: number, parts: number[], length = (p: number) => partLength(size, partSize, p)) {
  const r = await c.post(`/workspaces/${c.workspaceId}/uploads/${id}/parts`, { parts });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const { part, url } of r.body) {
    assert.match(url, /X-Amz-SignedHeaders=content-length%3Bhost/, 'размер входит в подпись');
    const put = await fetch(url, { method: 'PUT', body: new Uint8Array(length(part)).fill(part) });
    // Настоящее хранилище не примет часть другого размера: он входит в подпись. Имитация принимает.
    if (length(part) !== partLength(size, partSize, part)) assert.ok([200, 403].includes(put.status), String(put.status));
    else assert.equal(put.status, 200);
  }
}

test('докачка: обрыв после двух частей, продолжение, повтор завершения', async () => {
  const c = await signUp();
  const size = 40 * MB;
  const fp = print();
  const { upload } = (await begin(c, size, fp)).body;
  assert.deepEqual([upload.partSize, upload.uploaded], [16 * MB, []]);
  const url = `/workspaces/${c.workspaceId}/uploads/${upload.assetId}`;
  await send(c, upload.assetId, size, upload.partSize, [1, 3]);
  const early = await c.post(`${url}/complete`);
  assert.deepEqual([early.body.code, early.body.details], ['UPLOAD_INCOMPLETE', { missing: [2] }]);

  // Браузер перезапустили: тот же файл продолжает ту же выгрузку.
  const again = (await begin(c, size, fp)).body.upload;
  assert.equal(again.assetId, upload.assetId);
  assert.deepEqual(again.uploaded, [1, 3]);
  await send(c, upload.assetId, size, upload.partSize, [2]);
  assert.equal((await c.post(`${url}/parts`, { parts: [4] })).status, 400, 'лишней части нет');

  const done = await Promise.all([c.post(`${url}/complete`), c.post(`${url}/complete`)]);
  assert.ok(done.some((r) => r.status === 200));
  assert.equal((await c.post(`${url}/complete`)).body.status, 'queued');
  assert.equal((await sql(`SELECT count(*)::int n FROM jobs WHERE ref_id = $1`, [upload.assetId]))[0].n, 1, 'задача одна');
  assert.equal(await storage.size(`assets/${c.workspaceId}/${upload.assetId}/original`), size);
});

test('часть неверного размера не считается загруженной', async () => {
  const c = await signUp();
  const { upload } = (await begin(c, 1000)).body;
  await send(c, upload.assetId, 1000, upload.partSize, [1], () => 400);
  const url = `/workspaces/${c.workspaceId}/uploads/${upload.assetId}`;
  assert.deepEqual((await c.get(url)).body.uploaded, []);
  assert.equal((await c.post(`${url}/complete`)).body.code, 'UPLOAD_INCOMPLETE');
});

test('квота держится при одновременных выгрузках, отмена возвращает место', async () => {
  const c = await signUp();
  await sql('UPDATE workspaces SET storage_limit = 1000, file_limit = 700 WHERE id = $1', [c.workspaceId]);
  assert.deepEqual((await begin(c, 701)).body.details, { limit: 700 });
  const r = await Promise.all(Array.from({ length: 6 }, () => begin(c, 300)));
  assert.equal(r.filter((x) => x.status === 201).length, 3);
  assert.ok(r.filter((x) => x.status !== 201).every((x) => x.body.code === 'QUOTA_EXCEEDED'));
  assert.equal((await c.get(`/workspaces/${c.workspaceId}/usage`)).body.used, 900);
  const id = r.find((x) => x.status === 201)!.body.upload.assetId;
  assert.equal((await c.del(`/workspaces/${c.workspaceId}/uploads/${id}`)).status, 204);
  assert.equal((await begin(c, 300)).status, 201);
});

test('дубликат: по отпечатку просим хеш, решает только полный хеш', async () => {
  const c = await signUp();
  const fp = print();
  const { upload } = (await begin(c, 500, fp)).body;
  await send(c, upload.assetId, 500, upload.partSize, [1]);
  await c.post(`/workspaces/${c.workspaceId}/uploads/${upload.assetId}/complete`);
  await sql(`UPDATE assets SET status = 'ready', sha256 = $2 WHERE id = $1`, [upload.assetId, 'b'.repeat(64)]);
  assert.deepEqual((await begin(c, 500, fp)).body, { kind: 'confirm' });
  const same = (await begin(c, 500, fp, { sha256: 'b'.repeat(64) })).body;
  assert.deepEqual([same.kind, same.asset.id], ['duplicate', upload.assetId]);
  assert.equal((await begin(c, 500, fp, { sha256: 'c'.repeat(64) })).body.kind, 'upload');
  const other = await signUp();
  assert.equal((await begin(other, 500, fp)).body.kind, 'upload', 'чужое пространство о файле не узнаёт');
});

test('связь с проектом: удаление, возврат, чужой файл, уборка хранилища', async () => {
  const c = await signUp();
  const { upload } = (await begin(c, 100)).body;
  await send(c, upload.assetId, 100, upload.partSize, [1]);
  await c.post(`/workspaces/${c.workspaceId}/uploads/${upload.assetId}/complete`);
  const project = (await c.post(`/workspaces/${c.workspaceId}/projects`, { name: 'П' })).body;
  const save = async (who: Client, id: string, assets: string[]) => {
    const { version, document } = (await who.get(`/projects/${id}/document`)).body;
    document.mediaRefs = Object.fromEntries(assets.map((a, i) => [`m${i}`, { id: `m${i}`, assetId: a, name: 'x', interpretation: {} }]));
    assert.equal((await who.put(`/projects/${id}/document`, { baseVersion: version, document })).status, 200);
  };
  const list = async (who: Client, id: string) => (await who.get(`/projects/${id}/assets`)).body.map((a: any) => a.id);
  const asset = `/workspaces/${c.workspaceId}/assets/${upload.assetId}`;

  await save(c, project.id, [upload.assetId, 'не uuid']);
  assert.deepEqual(await list(c, project.id), [upload.assetId]);
  assert.equal((await c.del(asset)).body.code, 'ASSET_IN_USE');
  const copy = (await c.post(`/projects/${project.id}/duplicate`, { name: 'К' })).body;
  assert.deepEqual(await list(c, copy.id), [upload.assetId]);

  const spy = await signUp();
  const theirs = (await spy.post(`/workspaces/${spy.workspaceId}/projects`, { name: 'Ш' })).body;
  await save(spy, theirs.id, [upload.assetId]);
  assert.deepEqual(await list(spy, theirs.id), [], 'чужой файл через свой документ не открыть');

  await save(c, project.id, []);
  await save(c, copy.id, []);
  assert.equal((await c.del(asset)).status, 204);
  assert.equal((await c.get(`${asset}/urls`)).status, 404);
  await save(c, project.id, [upload.assetId]);
  assert.equal((await c.get(`${asset}/urls`)).status, 200, 'откат документа вернул файл');

  await save(c, project.id, []);
  await c.del(asset);
  await sql(`UPDATE assets SET deleted_at = now() - interval '31 days' WHERE id = $1`, [upload.assetId]);
  const key = `assets/${c.workspaceId}/${upload.assetId}/original`;
  assert.equal(await storage.size(key), 100);
  await app.get(CleanupService).run();
  assert.equal(await storage.size(key), null);
});

test('удаление пространства убирает файлы и незаконченные выгрузки', async () => {
  const c = await signUp();
  c.workspaceId = (await c.post('/workspaces', { name: 'Врем' })).body.id;
  const done = (await begin(c, 50)).body.upload;
  await send(c, done.assetId, 50, done.partSize, [1]);
  await c.post(`/workspaces/${c.workspaceId}/uploads/${done.assetId}/complete`);
  const open = (await begin(c, 60)).body.upload;
  const [{ provider_upload_id: uploadId }] = await sql('SELECT provider_upload_id FROM uploads WHERE asset_id = $1', [open.assetId]);
  assert.equal((await c.del(`/workspaces/${c.workspaceId}`)).status, 204);
  await app.get(CleanupService).run();
  assert.equal(await storage.size(`assets/${c.workspaceId}/${done.assetId}/original`), null);
  assert.equal(await storage.listParts(`assets/${c.workspaceId}/${open.assetId}/original`, uploadId), null);
  assert.equal((await sql('SELECT count(*)::int n FROM storage_garbage'))[0].n, 0);
});

test('Redis потерял задачу: сверка возвращает её, но не дублирует', async () => {
  const { Queue } = await import('bullmq');
  const { config } = await import('../src/config.js');
  const queue = new Queue('media', { connection: { url: config.REDIS_URL } });
  await queue.obliterate({ force: true });
  await sql(`UPDATE jobs SET updated_at = now() - interval '2 minutes' WHERE status = 'queued'`);
  const expected = (await sql(`SELECT count(*)::int n FROM jobs WHERE status = 'queued'`))[0].n;
  assert.ok(expected > 0);
  await app.get(MediaQueue).reconcile();
  await app.get(MediaQueue).reconcile();
  assert.equal(await queue.getWaitingCount(), expected);
  await queue.obliterate({ force: true });
  await queue.close();
});
