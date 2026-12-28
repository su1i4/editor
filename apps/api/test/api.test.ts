// Первым: он задаёт переменные окружения до загрузки кода api.
import { boot, Client, letters, PASSWORD, signUp, start, stop, tokenFor } from './helpers.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CONSENT_VERSION } from '@editor/schema';
import { DataSource } from 'typeorm';
import { CleanupService } from '../src/cleanup.service.js';
import { StorageService } from '../src/media/infra.js';

const golos = await readFile(new URL('../../../../packages/storage/fonts/GolosText.ttf', import.meta.url));

let app: NestExpressApplication;
before(async () => {
  app = await boot();
  await app.get(StorageService).setup(['http://localhost:3000']);
});
after(() => stop());
const sql = (q: string, p: unknown[] = []) => app.get(DataSource).query(q, p);
const newProject = async (c: Client, name = 'Ролик', ws = c.workspaceId) =>
  (await c.post(`/workspaces/${ws}/projects`, { name })).body;

const anExport = (id: string, more: object = {}) => ({
  id, runner: 'browser', name: 'Ролик', version: 1, sequenceId: 's', from: 0, to: 240_000, settings: { format: 'h264' }, ...more,
});
const anEffect = { id: 'e', type: 'gaussian', version: 1, enabled: true, params: { radius: { value: 3 } }, maskIds: [], seed: 1 };

test('регистрация, вход, одинаковый ответ на неверные данные', async () => {
  const a = await signUp();
  assert.equal((await a.get('/me')).body.emailVerified, false);
  assert.ok(!('passwordHash' in (await a.get('/me')).body));
  assert.equal((await a.post('/auth/register', { email: a.me.email.toUpperCase(), password: PASSWORD, name: 'x' })).body.code, 'EMAIL_TAKEN');
  const wrong = await new Client().post('/auth/login', { email: a.me.email, password: 'nope' });
  const absent = await new Client().post('/auth/login', { email: 'nobody@test.kg', password: 'nope' });
  assert.deepEqual([wrong.status, wrong.body.code], [401, 'INVALID_CREDENTIALS']);
  assert.deepEqual([absent.status, absent.body.code], [401, 'INVALID_CREDENTIALS']);
  assert.equal((await new Client().post('/auth/login', { email: a.me.email, password: PASSWORD })).status, 200);
});

test('одновременная регистрация на одну почту создаёт один аккаунт', async () => {
  const body = { email: 'race@test.kg', password: PASSWORD, name: 'x' };
  const r = await Promise.all(Array.from({ length: 5 }, () => new Client().post('/auth/register', body)));
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409, 409, 409]);
  const [row] = await sql(`SELECT count(*)::int n FROM workspaces w JOIN users u ON u.id = w.owner_id WHERE u.email = 'race@test.kg'`);
  assert.equal(row.n, 1);
});

test('повтор старого refresh закрывает цепочку, потерянный ответ нет', async () => {
  const a = await signUp();
  const old = a.cookies.get('refresh')!;
  assert.equal((await a.post('/auth/refresh')).status, 204);
  const retry = new Client();
  retry.cookies.set('refresh', old);
  assert.equal((await retry.post('/auth/refresh')).status, 204, 'в первые 30 секунд это повтор запроса');

  await sql(`UPDATE sessions SET rotated_at = now() - interval '1 minute' WHERE user_id = $1`, [a.me.id]);
  const thief = new Client();
  thief.cookies.set('refresh', old);
  assert.equal((await thief.post('/auth/refresh')).status, 401);
  assert.equal((await retry.post('/auth/refresh')).status, 401, 'цепочка закрыта и для владельца');
  assert.equal((await retry.get('/me')).status, 401, 'access тоже перестал работать');
});

test('выход, список устройств, отзыв, смена пароля', async () => {
  const a = await signUp();
  const b = new Client();
  await b.post('/auth/login', { email: a.me.email, password: PASSWORD });
  const list = (await a.get('/me/sessions')).body;
  assert.equal(list.length, 2);
  assert.equal(list.filter((s: any) => s.current).length, 1);
  const other = list.find((s: any) => !s.current).id;
  assert.equal((await (await signUp()).del(`/me/sessions/${other}`)).status, 404, 'чужую сессию не отозвать');
  assert.equal((await a.del(`/me/sessions/${other}`)).status, 204);
  assert.equal((await b.get('/me')).status, 401);

  await b.post('/auth/login', { email: a.me.email, password: PASSWORD });
  assert.equal((await a.post('/me/password', { current: 'nope', next: 'another password' })).body.code, 'WRONG_PASSWORD');
  assert.equal((await a.post('/me/password', { current: PASSWORD, next: 'another password' })).status, 204);
  assert.equal((await a.get('/me')).status, 200);
  assert.equal((await b.get('/me')).status, 401, 'остальные устройства вышли');
  const access = a.cookies.get('access')!;
  await a.post('/auth/logout');
  assert.equal(a.cookies.size, 0);
  a.cookies.set('access', access);
  assert.equal((await a.get('/me')).status, 401);
});

test('подтверждение почты и сброс пароля, ссылка одноразовая', async () => {
  const a = await signUp();
  const verify = await tokenFor(a.me.email);
  assert.equal((await a.post('/auth/reset', { token: verify, password: PASSWORD })).body.code, 'TOKEN_INVALID', 'не тот вид ссылки');
  assert.equal((await a.post('/auth/verify', { token: verify })).status, 204);
  assert.equal((await a.post('/auth/verify', { token: verify })).body.code, 'TOKEN_INVALID');
  assert.equal((await a.get('/me')).body.emailVerified, true);

  assert.equal((await a.post('/auth/forgot', { email: 'nobody@test.kg' })).status, 204);
  assert.equal((await a.post('/auth/forgot', { email: a.me.email })).status, 204);
  const token = await tokenFor(a.me.email);
  const both = await Promise.all([1, 2].map((i) => new Client().post('/auth/reset', { token, password: `new password ${i}` })));
  assert.deepEqual(both.map((r) => r.status).sort(), [204, 400]);
  assert.equal((await a.get('/me')).status, 401);
  assert.ok(!letters.some((l) => l.to === 'nobody@test.kg'));
});

test('чужой Origin, битый JSON, большой запрос, кривые поля', async () => {
  const a = await signUp();
  for (const origin of ['https://evil.example', 'null', '']) {
    assert.equal((await a.call('POST', '/workspaces', { name: 'x' }, { origin })).body.code, 'BAD_ORIGIN');
  }
  assert.equal((await a.call('POST', '/workspaces', '{bad')).body.code, 'VALIDATION');
  assert.equal((await a.post('/workspaces', { name: 'x'.repeat(1_100_000) })).status, 413);
  assert.deepEqual((await a.post('/workspaces', { name: '  ' })).body.details, { fields: ['name'] });
  assert.equal((await a.post('/workspaces', { name: 'a\0b' })).status, 400);
  assert.equal((await a.get('/projects/not-an-id')).status, 404);
  const missing = await a.get('/nothing-here');
  assert.deepEqual([missing.status, missing.body.code], [404, 'NOT_FOUND']);
  assert.ok(missing.body.requestId);
});

test('жизнь проекта: создать, переименовать, копия, архив, корзина, возврат', async () => {
  const a = await signUp();
  const p = (await a.post(`/workspaces/${a.workspaceId}/projects`, { name: 'Рилс', preset: 'vertical', frameRate: '29.97' })).body;
  assert.deepEqual([p.summary.width, p.summary.height, p.state], [1080, 1920, 'active']);
  assert.equal((await a.patch(`/projects/${p.id}`, { name: 'Рилс 2' })).body.name, 'Рилс 2');
  const copy = (await a.post(`/projects/${p.id}/duplicate`, { name: 'Копия' })).body;
  assert.deepEqual((await a.get(`/projects/${copy.id}/document`)).body.document, (await a.get(`/projects/${p.id}/document`)).body.document);

  const list = async (state: string) => (await a.get(`/workspaces/${a.workspaceId}/projects?state=${state}`)).body.items.map((x: any) => x.name);
  await a.post(`/projects/${copy.id}/archive`);
  assert.deepEqual([await list('active'), await list('archived')], [['Рилс 2'], ['Копия']]);
  assert.ok((await a.del(`/projects/${p.id}`)).body.purgeAt);
  assert.deepEqual([await list('active'), await list('trash')], [[], ['Рилс 2']]);
  assert.equal((await a.patch(`/projects/${p.id}`, { name: 'x' })).body.code, 'PROJECT_IN_TRASH');
  await a.post(`/projects/${p.id}/restore`);
  assert.deepEqual(await list('active'), ['Рилс 2']);

  await a.del(`/projects/${p.id}`);
  await a.del(`/projects/${copy.id}`);
  await sql(`UPDATE projects SET deleted_at = now() - interval '31 days' WHERE id = $1`, [p.id]);
  await app.get(CleanupService).run();
  assert.deepEqual(await list('trash'), ['Копия']);
});

test('список: страницы без пропусков при одинаковом времени, поиск не понимает шаблоны', async () => {
  const a = await signUp();
  for (let i = 0; i < 7; i++) await newProject(a, i === 3 ? '100% готово' : `Ролик ${i}`);
  await sql(`UPDATE projects SET updated_at = '2026-01-01 00:00:00.123456+00' WHERE workspace_id = $1`, [a.workspaceId]);
  const seen: string[] = [];
  let cursor: string | null = '';
  do {
    const page: any = (await a.get(`/workspaces/${a.workspaceId}/projects?limit=3${cursor ? `&cursor=${cursor}` : ''}`)).body;
    seen.push(...page.items.map((x: any) => x.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
  const found = (await a.get(`/workspaces/${a.workspaceId}/projects?search=${encodeURIComponent('%')}`)).body.items;
  assert.deepEqual(found.map((x: any) => x.name), ['100% готово']);
  assert.equal((await a.get(`/workspaces/${a.workspaceId}/projects?cursor=zzz`)).status, 400);
});

test('документ: гонка сохранений, проверка правил, хранится без изменений', async () => {
  const a = await signUp();
  const p = await newProject(a);
  const { version, document } = (await a.get(`/projects/${p.id}/document`)).body;
  assert.equal(version, 1);
  const seq = document.sequences[document.sequenceOrder[0]];
  seq.name = 'Ноль \0 и эмодзи 🎬';
  const r = await Promise.all(Array.from({ length: 4 }, () => a.put(`/projects/${p.id}/document`, { baseVersion: 1, document })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409]);
  assert.deepEqual((await a.get(`/projects/${p.id}/document`)).body, { version: 2, saveId: null, document });
  const saveId = '0198c0de-0000-7000-8000-000000000001';
  assert.equal((await a.put(`/projects/${p.id}/document`, { baseVersion: 2, saveId, document })).body.version, 3);
  assert.equal((await a.get(`/projects/${p.id}/document`)).body.saveId, saveId, 'вкладка узнаёт своё сохранение');

  const broken = structuredClone(document);
  broken.sequences[seq.id].trackOrder.push('ghost');
  const bad = await a.put(`/projects/${p.id}/document`, { baseVersion: 3, document: broken });
  assert.deepEqual([bad.status, bad.body.code], [422, 'DOCUMENT_INVALID']);
  assert.equal((await a.put(`/projects/${p.id}/document`, { baseVersion: 2, document: { schemaVersion: 99 } })).status, 422);
  assert.equal((await a.put(`/projects/${p.id}/document`, { baseVersion: 2, document: null })).status, 422);
  assert.equal((await a.get(`/projects/${p.id}/document`)).body.version, 3);
});

test('команда: приглашение, роли, выход', async () => {
  const owner = await signUp(true);
  const guest = await signUp();
  const stranger = await signUp();
  await tokenFor(guest.me.email);
  await tokenFor(stranger.me.email);
  const team = (await owner.post('/workspaces', { name: 'Студия' })).body.id;
  assert.equal((await owner.post(`/workspaces/${owner.workspaceId}/invitations`, { email: guest.me.email, role: 'viewer' })).body.code, 'PERSONAL_WORKSPACE');
  assert.equal((await owner.post(`/workspaces/${team}/invitations`, { email: guest.me.email, role: 'owner' })).status, 400);

  await owner.post(`/workspaces/${team}/invitations`, { email: guest.me.email, role: 'viewer' });
  const first = await tokenFor(guest.me.email);
  await owner.post(`/workspaces/${team}/invitations`, { email: guest.me.email, role: 'viewer' });
  const token = await tokenFor(guest.me.email);
  assert.equal((await owner.get(`/workspaces/${team}/invitations`)).body.length, 1);
  assert.equal((await guest.post('/invitations/accept', { token: first })).body.code, 'TOKEN_INVALID');
  assert.equal((await stranger.post('/invitations/accept', { token })).body.code, 'INVITE_OTHER_EMAIL');
  assert.equal((await guest.post('/invitations/accept', { token })).status, 200);
  assert.equal((await owner.post(`/workspaces/${team}/invitations`, { email: guest.me.email, role: 'viewer' })).body.code, 'ALREADY_MEMBER');

  const p = await newProject(owner, 'Общий', team);
  assert.equal((await guest.get(`/projects/${p.id}`)).body.role, 'viewer');
  assert.equal((await guest.patch(`/projects/${p.id}`, { name: 'x' })).status, 403);
  assert.equal((await guest.del(`/workspaces/${team}/members/${owner.me.id}`)).status, 403);
  await owner.patch(`/workspaces/${team}/members/${guest.me.id}`, { role: 'admin' });
  assert.equal((await guest.patch(`/projects/${p.id}`, { name: 'x' })).status, 200);
  assert.equal((await guest.patch(`/workspaces/${team}/members/${owner.me.id}`, { role: 'viewer' })).body.code, 'OWNER_IMMUTABLE');
  assert.equal((await guest.del(`/workspaces/${team}`)).status, 403);
  assert.equal((await owner.del(`/workspaces/${team}/members/${owner.me.id}`)).body.code, 'OWNER_IMMUTABLE');
  assert.equal((await guest.del(`/workspaces/${team}/members/${guest.me.id}`)).status, 204);
  assert.equal((await guest.get(`/projects/${p.id}`)).status, 404, 'доступ пропал сразу');
  assert.equal((await owner.del(`/workspaces/${team}`)).status, 204);
  assert.equal((await owner.del(`/workspaces/${owner.workspaceId}`)).body.code, 'PERSONAL_WORKSPACE');
});

test('каждый маршрут закрыт для чужих и без входа', async () => {
  const owner = await signUp(true);
  const team = (await owner.post('/workspaces', { name: 'Закрытая' })).body.id;
  const p = await newProject(owner, 'Тайна', team);
  const invitation = (await owner.post(`/workspaces/${team}/invitations`, { email: 'x@test.kg', role: 'viewer' })).body.id;
  const session = (await owner.get('/me/sessions')).body[0].id;
  const asset = (await owner.post(`/workspaces/${team}/uploads`, { name: 'x.mp4', size: 10, fingerprint: 'a'.repeat(64) })).body.upload.assetId;
  const exportId = randomUUID();
  await owner.post(`/projects/${p.id}/exports`, anExport(exportId));
  const presetId = (await owner.post(`/workspaces/${team}/export-presets`, { name: 'x', settings: { format: 'gif' } })).body.id;
  const lutId = (await owner.post(`/workspaces/${team}/luts`, { name: 'x', cube: 'LUT_1D_SIZE 2\n0 0 0\n1 1 1' })).body.id;
  const effectPresetId = (await owner.post(`/workspaces/${team}/effect-presets`, { name: 'x', effects: [anEffect] })).body.id;
  const fontId = (await owner.raw(`/workspaces/${team}/fonts`, golos)).body.id;
  const consentId = (await owner.post(`/workspaces/${team}/ai/consents`, { scope: 'speech', version: CONSENT_VERSION })).body[0].id;
  const jobId = randomUUID();
  await sql(`INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input) VALUES ($1, 'speech', $2, $3, 'queued', $4, $5, '{}')`, [jobId, team, asset, p.id, owner.me.id]);
  const memoryId = (await owner.post(`/workspaces/${team}/ai/memory`, { scope: 'workspace', text: 'x' })).body[0].id;
  const [threadId, runId] = [randomUUID(), randomUUID()];
  await sql(`INSERT INTO ai_threads (id, project_id, created_by, title) VALUES ($1, $2, $3, 'x')`, [threadId, p.id, owner.me.id]);
  await sql(`INSERT INTO ai_runs (id, thread_id, project_id, workspace_id, created_by, mode, quality, recipe, brief, status, base_version, credits_price) VALUES ($1, $2, $3, $4, $5, 'assist', 'fast', 'free', '{"text":"x"}', 'canceled', 1, 3)`, [runId, threadId, p.id, team, owner.me.id]);
  const stranger = await signUp();

  const ids: Record<string, string> = {
    workspaceId: team, projectId: p.id, userId: owner.me.id, invitationId: invitation, sessionId: session, assetId: asset, exportId, presetId, lutId, effectPresetId, fontId, consentId, jobId, memoryId, threadId, runId, family: 'golostext', file: '0',
  };
  /** Маршруты без входа. Новый публичный маршрут надо осознанно дописать сюда. */
  const open = new Set([
    'POST /auth/register', 'POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout',
    'POST /auth/verify', 'POST /auth/forgot', 'POST /auth/reset', 'GET /health/live', 'GET /health/ready',
  ]);
  const router = (app.getHttpAdapter().getInstance() as any).router;
  const routes: [string, string][] = router.stack
    .filter((l: any) => l.route)
    .flatMap((l: any) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), l.route.path.replace('/api/v1', '')]));
  assert.ok(routes.length >= 35, `нашлось маршрутов: ${routes.length}`);

  for (const [method, path] of routes) {
    if (open.has(`${method} ${path}`)) continue;
    const url = path.replace(/:(\w+)/g, (_, k: string) => ids[k] ?? assert.fail(`неизвестный параметр ${k} в ${path}`));
    const body = method === 'GET' ? undefined : {};
    assert.equal((await new Client().call(method, url, body)).status, 401, `${method} ${path} без входа`);
    // Витрина шрифтов одна на всех, кто вошёл.
    if (path.includes(':') && !path.startsWith('/fonts/')) assert.equal((await stranger.call(method, url, body)).status, 404, `${method} ${path} чужим`);
  }
  assert.equal((await owner.get(`/projects/${p.id}`)).body.name, 'Тайна');
});

test('перезапуск сервера не теряет вход и проект', async () => {
  const a = await signUp();
  const p = await newProject(a, 'Переживёт');
  await stop();
  app = await start();
  assert.equal((await a.get(`/projects/${p.id}`)).body.name, 'Переживёт');
  assert.equal((await a.get(`/projects/${p.id}/document`)).body.version, 1);
});

test('экспорт: сервер берёт свою копию документа, повтор не задваивает, лимит держится', async () => {
  const a = await signUp();
  const p = await newProject(a);
  const { document } = (await a.get(`/projects/${p.id}/document`)).body;
  const sequenceId = document.sequenceOrder[0];
  const url = `/projects/${p.id}/exports`;
  const body = (more: object = {}) => anExport(randomUUID(), { runner: 'server', sequenceId, ...more });

  assert.equal((await a.post(url, body({ version: 7 }))).body.code, 'DOCUMENT_STALE');
  assert.equal((await a.post(url, body({ sequenceId: 'нет' }))).status, 400);
  assert.equal((await a.post(url, body({ settings: { format: 'gif' } }))).status, 400, 'GIF делает только браузер');
  assert.equal((await a.post(url, body({ to: 0 }))).status, 400);
  assert.equal((await a.post(url, body({ settings: { format: 'h264', width: 101 } }))).status, 400, 'нечётная сторона');

  const first = body();
  assert.equal((await a.post(url, first)).body.status, 'queued');
  assert.equal((await a.post(url, first)).status, 201);
  assert.equal((await a.get(url)).body.length, 1);
  const [row] = await sql('SELECT document FROM exports WHERE id = $1', [first.id]);
  assert.deepEqual(row.document, document);

  const more = await Promise.all(Array.from({ length: 5 }, () => a.post(url, body())));
  assert.deepEqual(more.map((r) => r.status).sort(), [201, 201, 409, 409, 409]);
  assert.equal((await a.post(`${url}/${first.id}/cancel`)).body.status, 'canceled');
  assert.equal((await a.post(url, body())).status, 201, 'отменённый освободил место');
  assert.equal((await a.get(`${url}/${first.id}/url`)).status, 404, 'файла ещё нет');
  assert.equal((await a.patch(`${url}/${first.id}`, { status: 'done' })).status, 403, 'чужой ход: его ведёт сервер');
});

test('экспорт браузера: история, прерванная вкладка, права, уборка файлов', async () => {
  const a = await signUp(true);
  const team = (await a.post('/workspaces', { name: 'Команда' })).body.id;
  const p = await newProject(a, 'Ролик', team);
  const url = `/projects/${p.id}/exports`;
  const e = anExport(randomUUID());
  assert.equal((await a.post(url, e)).body.status, 'running');
  assert.equal((await a.patch(`${url}/${e.id}`, { status: 'running', progress: 0.5 })).body.progress, 0.5);
  await sql(`UPDATE exports SET updated_at = now() - interval '11 minutes' WHERE id = $1`, [e.id]);
  await app.get(CleanupService).run();
  assert.deepEqual(((x) => [x.status, x.error])((await a.get(url)).body[0]), ['failed', 'INTERRUPTED']);
  // Вкладка просто спала и всё-таки закончила.
  const done = (await a.patch(`${url}/${e.id}`, { status: 'done', size: 1000 })).body;
  assert.deepEqual([done.status, done.error, done.size, done.hasFile, done.author], ['done', null, 1000, false, a.me.email ? done.author : '']);
  assert.equal((await a.patch(`${url}/${e.id}`, { status: 'failed' })).body.status, 'done', 'готовое не портится');

  const storage = app.get(StorageService);
  const file = `exports/${team}/${e.id}/file`;
  await storage.completeUpload(file, await storage.createUpload(file), []).catch(() => {});
  await sql(`UPDATE exports SET runner = 'server', storage_key = $2, finished_at = now() - interval '31 days' WHERE id = $1`, [e.id, file]);
  assert.match((await a.get(`${url}/${e.id}/url`)).body.url, /attachment/);
  await app.get(CleanupService).run();
  assert.equal((await a.get(url)).body[0].hasFile, false);
  assert.equal((await sql('SELECT count(*)::int n FROM storage_garbage'))[0].n, 0);
});

test('пресеты: свои и общие', async () => {
  const a = await signUp(true);
  const team = (await a.post('/workspaces', { name: 'Команда' })).body.id;
  const b = await signUp(true);
  await sql(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')`, [team, b.me.id]);
  const url = `/workspaces/${team}/export-presets`;
  const own = (await a.post(url, { name: 'Мой', settings: { format: 'webp', height: 480 } })).body;
  const shared = (await a.post(url, { name: 'Общий', shared: true, settings: { format: 'hevc' } })).body;
  assert.deepEqual((await b.get(url)).body.map((x: any) => [x.name, x.mine]), [['Общий', false]]);
  assert.equal((await b.del(`${url}/${own.id}`)).status, 404);
  assert.equal((await b.del(`${url}/${shared.id}`)).status, 403);
  assert.equal((await a.del(`${url}/${shared.id}`)).status, 204);
  assert.equal((await a.get(url)).body[0].settings.height, 480);
});

test('LUT и наборы эффектов: сломанный файл, чужое, общее', async () => {
  const a = await signUp(true);
  const team = (await a.post('/workspaces', { name: 'Команда' })).body.id;
  const b = await signUp(true);
  await sql(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')`, [team, b.me.id]);
  const luts = `/workspaces/${team}/luts`;
  assert.equal((await a.post(luts, { name: 'x', cube: 'LUT_3D_SIZE 2\n0 0 0' })).body.code, 'LUT_INVALID');
  const big = `LUT_3D_SIZE 65\n${'0.123456 0.123456 0.123456\n'.repeat(65 ** 3)}`;
  const lut = (await a.post(luts, { name: 'Кино', cube: big })).body;
  assert.equal((await b.get(luts)).body[0].name, 'Кино');
  assert.equal((await b.get(`${luts}/${lut.id}`)).body.cube.length, big.length);
  assert.equal((await b.del(`${luts}/${lut.id}`)).status, 204);

  const presets = `/workspaces/${team}/effect-presets`;
  await a.post(presets, { name: 'Мой', effects: [anEffect] });
  const shared = (await a.post(presets, { name: 'Общий', shared: true, effects: [anEffect] })).body;
  assert.deepEqual((await b.get(presets)).body.map((x: any) => [x.name, x.mine, x.effects[0].params.radius.value]), [['Общий', false, 3]]);
  assert.equal((await b.del(`${presets}/${shared.id}`)).status, 403);
  assert.equal((await a.post(presets, { name: 'x', effects: [] })).status, 400);
});

test('шрифты: витрина, свой файл в трёх форматах, мусор, доступ', async () => {
  const { deflateSync } = await import('node:zlib');
  const a = await signUp(true);
  const team = (await a.post('/workspaces', { name: 'Ариптер' })).body.id;
  const base = `/workspaces/${team}/fonts`;
  const ttf = await a.bytes('/fonts/golostext/0');
  assert.ok(ttf.equals(golos));
  assert.equal((await a.get('/fonts/golostext/7')).status, 404);
  assert.equal((await a.get('/fonts/..%2f/0')).status, 404);
  const own = (await a.raw(base, golos)).body;
  assert.deepEqual([own.name, own.cyrillic, own.kyrgyz, own.axes.wght], ['Golos Text', true, true, [400, 400, 900]]);
  assert.ok((await a.bytes(`${base}/${own.id}`)).equals(golos));
  // WOFF собираем сами: те же таблицы, каждая сжата.
  const n = golos.readUInt16BE(4);
  const dir = Buffer.alloc(44 + n * 20);
  dir.write('wOFF', 0, 'latin1'); golos.copy(dir, 4, 0, 4); dir.writeUInt16BE(n, 12);
  const parts = [dir];
  let at = dir.length;
  for (let i = 0; i < n; i++) {
    const [r, w] = [12 + i * 16, 44 + i * 20];
    const [offset, size] = [golos.readUInt32BE(r + 8), golos.readUInt32BE(r + 12)];
    const raw = golos.subarray(offset, offset + size);
    const z = deflateSync(raw);
    const body = z.length < size ? z : raw;
    golos.copy(dir, w, r, r + 4); dir.writeUInt32BE(at, w + 4); dir.writeUInt32BE(body.length, w + 8); dir.writeUInt32BE(size, w + 12); golos.copy(dir, w + 16, r + 4, r + 8);
    parts.push(body); at += body.length;
  }
  assert.equal((await a.raw(base, Buffer.concat(parts))).body.name, 'Golos Text');
  const { compress } = await import('wawoff2' as string);
  assert.equal((await a.raw(base, Buffer.from(await compress(golos)))).body.kyrgyz, true);
  for (const bad of [Buffer.from('не шрифт'), golos.subarray(0, 400), Buffer.from('wOF2xxxxxxxxxxxx')]) assert.equal((await a.raw(base, bad)).body.code, 'FONT_INVALID');
  assert.equal((await a.get(base)).body.length, 3);
  assert.equal((await a.del(`${base}/${own.id}`)).status, 204);
  assert.equal((await a.get(`${base}/${own.id}`)).status, 404);
  assert.equal(Number((await sql(`SELECT count(*) FROM storage_garbage WHERE prefix LIKE '%' || $1 || '%'`, [own.id]))[0].count), 1);
});
