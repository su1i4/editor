// Первым: он задаёт переменные окружения до загрузки кода api.
import { boot, Client, signUp, stop } from './helpers.js';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AGENT_QUEUE, CONSENT_VERSION, DESCRIBE_QUEUE, type CreateRun, type ProjectDoc, type Run, type ServerEvent } from '@editor/schema';
import { assetPrefix } from '@editor/storage';
import { addMedia, COMMANDS, execute, placeClips } from '@editor/timeline';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { StorageService } from '../src/media/infra.js';

/** Весь путь просьбы: api, очередь, worker-agent отдельным процессом и поставщик, которого изображает stub.mjs. */
const stubFile = '../../../worker-agent/test/stub.mjs';
type Reply = { text?: string; calls?: { name: string; args: unknown }[]; status?: number; wait?: number };
type Stub = { env: Record<string, string>; log: { vendor: string; model: string; all: string; results: string[]; at: number }[]; script: (...r: Reply[]) => void; close: () => void };
let app: NestExpressApplication;
let storage: StorageService;
let stub: Stub;
let worker: ChildProcess | null = null;
const log: string[] = [];
const queues: Queue[] = [];
const S = 240_000;

before(async () => {
  app = await boot();
  storage = app.get(StorageService);
  await storage.setup(['http://localhost:3000']);
  for (const n of [AGENT_QUEUE, DESCRIBE_QUEUE]) { const q = new Queue(n, { connection: { url: process.env.REDIS_URL! } }); await q.obliterate({ force: true }); queues.push(q); }
  stub = await (await import(stubFile) as { startStub: () => Promise<Stub> }).startStub();
});
const streams: AbortController[] = [];
after(async () => {
  streams.forEach((x) => x.abort());
  await stopWorker();
  stub.close();
  for (const q of queues) { await q.obliterate({ force: true }); await q.close(); }
  await stop();
});

const sql = (q: string, p: unknown[] = []) => app.get(DataSource).query(q, p);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => Promise<T | undefined | false> | T | undefined | false, tries = 200): Promise<T> {
  for (let i = 0; i < tries; i++) { const r = await f(); if (r) return r; await wait(50); }
  throw new Error(`не дождались: ${what}\n${log.join('')}`);
}
async function startWorker(env: Record<string, string> = {}) {
  await sql(`DELETE FROM ai_services WHERE name = 'agent'`);
  worker = spawn(process.execPath, [fileURLToPath(new URL('../../../worker-agent/dist/src/main.js', import.meta.url))], { env: { ...process.env, ...stub.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [worker.stdout!, worker.stderr!]) s.on('data', (b) => log.push(String(b)));
  await until('worker-agent', async () => (await sql(`SELECT 1 FROM ai_services WHERE name = 'agent'`)).length > 0);
}
async function stopWorker(signal: NodeJS.Signals = 'SIGTERM') {
  if (!worker) return;
  const gone = new Promise((r) => worker!.on('exit', r));
  worker.kill(signal);
  await gone;
  worker = null;
}

const FIRST = 'Добрый день, меня зовут Айбек.';
/** Проект с расшифрованным файлом на таймлайне. */
async function project(c: Client) {
  const id = (await c.post(`/workspaces/${c.workspaceId}/projects`, { name: 'П' })).body.id as string;
  const asset = uuid();
  await sql(`INSERT INTO assets (id, workspace_id, name, size, status, kind, fingerprint, meta) VALUES ($1, $2, 'Интервью.mp4', 5, 'ready', 'video', $3, $4)`, [asset, c.workspaceId, asset.replaceAll('-', '').padStart(64, '0'), JSON.stringify({ container: 'mp4', duration: 10 * S, video: { width: 1920, height: 1080 }, audio: {} })]);
  const { document, version } = (await c.get(`/projects/${id}/document`)).body as { document: ProjectDoc; version: number };
  const q = document.sequenceOrder[0]!;
  const by = (n: string) => Object.values(document.sequences[q]!.tracks).find((t) => t.name === n)!.id;
  let doc = execute(document, addMedia, { id: 'm', assetId: asset, name: 'Интервью.mp4', kind: 'video', hasAudio: true, duration: 10 * S, interpretation: {} }, 'a');
  doc = execute(doc, placeClips, { sequenceId: q, at: 0, mode: 'overwrite', clips: [{ trackId: by('V1'), mediaRefId: 'm', sourceIn: 0, duration: 10 * S, audio: false }, { trackId: by('A1'), mediaRefId: 'm', sourceIn: 0, duration: 10 * S, audio: true }] }, 'b');
  const saved = await c.put(`/projects/${id}/document`, { baseVersion: version, saveId: uuid(), document: doc });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const words = [...FIRST.split(' '), 'Ремонт', 'стоит', 'двести', 'тысяч.'].map((w, n) => [Math.round((n * 0.8 + 0.5) * S), Math.round((n * 0.8 + 1.1) * S), w, 0, 0]);
  const key = `${assetPrefix(c.workspaceId, asset)}speech.json`;
  await storage.put(key, Buffer.from(JSON.stringify({ version: 1, model: 'm', language: 'ru', duration: 10 * S, speakers: 1, words, speech: [] })), 'application/json');
  await sql(`INSERT INTO transcripts (id, asset_id, language, model, storage_key, size, duration, words, speakers) VALUES ($1, $2, 'ru', 'm', $3, 1, $4, 9, 1)`, [uuid(), asset, key, 10 * S]);
  for (const [n, [text, a, b]] of ([[FIRST, 0, 5], ['Ремонт стоит двести тысяч.', 5, 9]] as const).entries()) {
    await sql(`INSERT INTO media_segments (id, asset_id, kind, number, start_tick, end_tick, text, meta, version) VALUES ($1, $2, 'phrase', $3, $4, $5, $6, $7, 1)`, [uuid(), asset, n, words[a]![0], words[b - 1]![1], text, JSON.stringify({ speaker: 0, words: [a, b] })]);
  }
  return { id, asset, sequenceId: q, version: saved.body.version as number, doc, clip: Object.values(doc.sequences[q]!.items)[1]!.id };
}
type P = Awaited<ReturnType<typeof project>>;
/** Подтверждённая почта, согласие, режим «Помощник». */
async function ready() {
  const c = await signUp(true);
  const p = await project(c);
  assert.equal((await c.put(`/projects/${p.id}/ai`, { mode: 'assist' })).body.credits, 100);
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'material', version: CONSENT_VERSION });
  return { c, p };
}
const request = (p: P, text: string, o: Partial<CreateRun> = {}): CreateRun => ({ id: uuid(), threadId: uuid(), text, baseVersion: p.version, focus: { sequenceId: p.sequenceId, selection: [], playhead: 0, range: null }, quality: 'fast', credits: 3, ...o });
async function send(c: Client, p: P, body: CreateRun): Promise<Run> { const r = await c.post(`/projects/${p.id}/ai/runs`, body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; }
const reach = (c: Client, p: P, id: string, ...status: Run['status'][]) => until(status.join(), async () => { const r = (await c.get(`/projects/${p.id}/ai/runs/${id}`)).body as Run; return status.includes(r.status) && r; });
const credits = async (c: Client, p: P) => (await c.get(`/projects/${p.id}/ai`)).body.credits as number;
const quiet = (gain = 0.5): Reply => ({ calls: [{ name: 'edit', args: { label: 'Тише', ops: [{ command: 'timeline.setGain', args: { ids: ['c2'], gain } }] } }] });
const end = (text = 'Готово.', o = {}): Reply => ({ calls: [{ name: 'finish', args: { text, ...o } }] });

test('«Без ИИ» по умолчанию: ни одного запроса к модели, пока человек сам не включил и не разрешил', async () => {
  const c = await signUp(true);
  const p = await project(c);
  const calls = stub.log.length;
  assert.equal((await c.get(`/projects/${p.id}/ai`)).body.mode, 'off');
  const url = `/projects/${p.id}/ai/runs`;
  assert.deepEqual([(await c.post(url, request(p, 'x'))).body.code], ['AI_OFF']);
  await c.put(`/projects/${p.id}/ai`, { mode: 'assist' });
  const no = await c.post(url, request(p, 'x'));
  assert.deepEqual([no.status, no.body.code, no.body.details], [403, 'CONSENT_REQUIRED', { scope: 'material' }]);
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'material', version: CONSENT_VERSION });
  assert.equal((await c.post(url, request(p, 'x'))).body.code, 'AI_DISABLED', 'сервис не запущен');
  await startWorker();
  const state = (await c.get(`/projects/${p.id}/ai`)).body;
  assert.deepEqual([state.available, state.vendors.sort(), state.credits], [true, ['Anthropic', 'OpenAI'], 100]);
  assert.equal((await c.post(url, request(p, 'x', { credits: 1 }))).body.code, 'PRICE_CHANGED');
  assert.equal((await c.put(`/workspaces/${c.workspaceId}/ai/settings`, { hidden: true, monthlyCap: null })).status, 200);
  assert.equal((await c.post(url, request(p, 'x'))).body.code, 'AI_OFF', 'владелец скрыл ИИ');
  assert.equal(stub.log.length, calls, 'к моделям не ушло ничего');
  assert.equal(await credits(c, p), 100);
});

test('просьба целиком: контекст, правка, один приём, кредиты, события только хозяину', async () => {
  const { c, p } = await ready();
  const mate = await signUp();
  await sql(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')`, [c.workspaceId, mate.me.id]);
  const [mine, foreign] = [await listen(c), await listen(mate)];
  await c.post(`/workspaces/${c.workspaceId}/ai/memory`, { scope: 'project', projectId: p.id, text: 'Логотип всегда справа' });
  stub.script(quiet(), end('Сделал тише.', { places: [{ at: '2s', label: 'Здесь' }], decisions: [{ part: 'p2', use: true, reason: 'про цену' }] }));
  const body = request(p, 'Сделай тише');
  const run = await send(c, p, body);
  assert.deepEqual([(await send(c, p, body)).id, run.credits], [run.id, 3], 'повтор запроса не запускает второй раз');
  const done = await reach(c, p, run.id, 'ready');
  assert.equal(done.result!.batch!.size, 'small');
  const o = done.result!.batch!.ops[0]!;
  const doc = execute(p.doc, COMMANDS.get(o.id)!, o.args as never, o.seed);
  assert.equal(doc.sequences[p.sequenceId]!.items[p.clip]!.audio!.gain.value, 0.5);
  const seen = stub.log.at(-2)!;
  assert.match(seen.all, /p1 .*Добрый день, меня зовут Айбек/);
  assert.match(seen.all, /Логотип всегда справа/);
  assert.deepEqual([seen.vendor, seen.model], ['openai', 'gpt-6-luna']);
  assert.equal((await c.get(`/projects/${p.id}/document`)).body.version, p.version, 'сервер документ не меняет');
  assert.equal((await c.post(`/projects/${p.id}/ai/runs/${run.id}/accept`, { how: 'here' })).status, 200);
  assert.equal((await c.post(`/projects/${p.id}/ai/runs/${run.id}/accept`, { how: 'here' })).status, 409, 'вторая вкладка ту же правку не применит');
  assert.equal(await credits(c, p), 97);
  assert.deepEqual((await sql(`SELECT kind, amount FROM usage_ledger WHERE ref = $1`, [run.id])), [{ kind: 'charge', amount: -3 }]);
  assert.equal((await sql('SELECT reason FROM ai_decisions WHERE run_id = $1', [run.id]))[0].reason, 'про цену');
  assert.equal((await mate.get(`/projects/${p.id}/ai/runs/${run.id}`)).status, 404, 'чужой диалог закрыт даже своим');
  await until('события', () => mine.got.some((e) => e.type === 'run.ready' && e.id === run.id));
  assert.equal(foreign.got.filter((e) => e.type !== 'job.progress').length, 0);
  // Следующая просьба помнит разговор и журнал решений.
  stub.script({ calls: [{ name: 'read_history', args: {} }] }, end('Потому что он про цену.'));
  const why = await send(c, p, request(p, 'Почему этот фрагмент?', { threadId: body.threadId }));
  const answer = await reach(c, p, why.id, 'accepted');
  assert.equal(answer.result!.batch, null, 'вопрос ничего не правит');
  assert.match(stub.log.at(-1)!.results[0]!, /взято f1 .*про цену/);
  assert.match(stub.log.at(-1)!.all, /Человек: Сделай тише\nВы: Сделал тише\./);
  assert.equal((await c.get(`/projects/${p.id}/ai/threads/${body.threadId}/runs`)).body.length, 2);
  mine.close(); foreign.close();
});

test('стоп за три секунды и возврат кредитов; продолжение с того же места', async () => {
  const { c, p } = await ready();
  stub.script(quiet(), { wait: 20_000, text: 'поздно' });
  const run = await send(c, p, request(p, 'x'));
  await until('первый шаг', async () => (await c.get(`/projects/${p.id}/ai/runs/${run.id}`)).body.steps === 1);
  assert.equal((await c.post(`/projects/${p.id}/ai/runs`, request(p, 'вторая'))).body.code, 'RUN_BUSY');
  const calls = stub.log.length;
  const t = Date.now();
  // «Без ИИ» останавливает агента (AS-04).
  await c.put(`/projects/${p.id}/ai`, { mode: 'off' });
  await until('воркер бросил', async () => (await queues[0]!.getActiveCount()) === 0);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} мс`);
  assert.equal(await credits(c, p), 100);
  await wait(300);
  assert.ok(stub.log.length <= calls + 1);
  await c.put(`/projects/${p.id}/ai`, { mode: 'assist' });
  stub.script(end('Доделал.'));
  assert.equal((await c.post(`/projects/${p.id}/ai/runs/${run.id}/resume`, { baseVersion: p.version })).status, 200);
  const done = await reach(c, p, run.id, 'ready');
  assert.equal(done.result!.batch!.ops.length, 1, 'правка первого шага на месте');
  assert.equal(await credits(c, p), 97);
});

test('вопрос и большая цена: ждём человека, лишнего не списываем', async () => {
  const { c, p } = await ready();
  stub.script({ calls: [{ name: 'ask_user', args: { text: 'Какой?', options: ['Первый', 'Второй'] } }] }, end('Понял.'));
  const one = await send(c, p, request(p, 'x'));
  assert.deepEqual((await reach(c, p, one.id, 'waiting')).question, { text: 'Какой?', options: ['Первый', 'Второй'] });
  await c.post(`/projects/${p.id}/ai/runs/${one.id}/answer`, { text: 'Второй' });
  await reach(c, p, one.id, 'accepted');
  assert.match(stub.log.at(-1)!.results.at(-1)!, /Человек ответил: Второй/);
  stub.script({ calls: [{ name: 'take_on', args: { why: 'Нужно отобрать лучшее' } }] }, end('Собрал.'));
  const two = await send(c, p, request(p, 'Собери ролик'));
  assert.equal((await reach(c, p, two.id, 'waiting')).wait, 'price');
  assert.equal(await credits(c, p), 94);
  await c.post(`/projects/${p.id}/ai/runs/${two.id}/approve`);
  await reach(c, p, two.id, 'accepted');
  assert.equal(stub.log.at(-1)!.model, 'claude-sonnet-5-6');
  assert.equal(await credits(c, p), 57, '100 − 3 − 40');
  // Третья такая не влезет: 57 − 40 = 17.
  await sql(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref) VALUES ($1, $2, 'ai_credits', 'charge', -55, 'x')`, [uuid(), c.workspaceId]);
  const poor = await c.post(`/projects/${p.id}/ai/runs`, request(p, 'x'));
  assert.deepEqual([poor.status, poor.body.code, poor.body.details.left], [402, 'CREDITS_EXHAUSTED', 2]);
});

test('воркер убит посреди шага: задача доходит до конца, правка одна, списание одно', async () => {
  const { c, p } = await ready();
  stub.script(quiet(), { wait: 60_000 });
  const run = await send(c, p, request(p, 'x'));
  await until('первый шаг', async () => (await c.get(`/projects/${p.id}/ai/runs/${run.id}`)).body.steps === 1);
  await wait(200);
  await stopWorker('SIGKILL');
  // Как прошла бы минута: сверка api возвращает задачу в очередь.
  await sql(`UPDATE ai_runs SET updated_at = now() - interval '2 minutes' WHERE id = $1`, [run.id]);
  stub.script(end('Доделал.'));
  await startWorker();
  const { AgentQueue } = await import('../src/media/infra.js');
  await app.get(AgentQueue).reconcile();
  const done = await reach(c, p, run.id, 'ready');
  assert.deepEqual([done.result!.batch!.ops.length, await credits(c, p)], [1, 97]);
  assert.equal((await sql('SELECT count(*)::int AS n FROM usage_ledger WHERE ref = $1', [run.id]))[0].n, 1);
});

test('отобрали доступ, отозвали согласие, поставщики лежат', async () => {
  const { c, p } = await ready();
  stub.script(quiet(), { ...quiet(0.4), wait: 600 }, end());
  const run = await send(c, p, request(p, 'x'));
  await until('первый шаг', async () => (await c.get(`/projects/${p.id}/ai/runs/${run.id}`)).body.steps === 1);
  const [consent] = (await c.get(`/workspaces/${c.workspaceId}/ai/consents`)).body;
  assert.equal((await c.del(`/workspaces/${c.workspaceId}/ai/consents/${consent.id}`)).status, 204);
  assert.equal((await reach(c, p, run.id, 'canceled')).result, null);
  assert.equal(await credits(c, p), 100);
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'material', version: CONSENT_VERSION });
  await wait(800);
  stub.script(quiet(), { ...quiet(0.4), wait: 600 }, end());
  const lost = await send(c, p, request(p, 'x'));
  await until('первый шаг', async () => (await sql('SELECT steps FROM ai_runs WHERE id = $1', [lost.id]))[0].steps === 1);
  await sql(`UPDATE workspace_members SET role = 'viewer' WHERE user_id = $1`, [c.me.id]);
  await until('отказ', async () => (await sql('SELECT error_code FROM ai_runs WHERE id = $1', [lost.id]))[0].error_code === 'ACCESS_LOST');
  await sql(`UPDATE workspace_members SET role = 'owner' WHERE user_id = $1`, [c.me.id]);
  stub.script(...Array(6).fill({ status: 503 }));
  const down = await send(c, p, request(p, 'x'));
  const w = await until('ждём поставщика', async () => { const r = (await c.get(`/projects/${p.id}/ai/runs/${down.id}`)).body as Run; return r.wait === 'provider' && r; }, 400);
  assert.equal(w.status, 'waiting');
  stub.script(end('Дождался.'));
  await sql(`UPDATE ai_runs SET wake_at = now() WHERE id = $1`, [down.id]);
  assert.equal((await reach(c, p, down.id, 'accepted')).result!.text, 'Дождался.');
});

test('поиск: по словам с другими окончаниями, чужой проект закрыт; дневной предел останавливает новые просьбы', async () => {
  const { c, p } = await ready();
  const other = await signUp();
  const found = (await c.post(`/projects/${p.id}/ai/search`, { query: 'о ремонте' })).body;
  assert.deepEqual([found.byMeaning, found.results.map((r: { text: string }) => r.text)], [false, ['Ремонт стоит двести тысяч.']]);
  assert.equal((await other.post(`/projects/${p.id}/ai/search`, { query: 'ремонт' })).status, 404);
  assert.deepEqual((await c.post(`/projects/${p.id}/ai/search`, { query: `'); DROP TABLE users; --` })).body.results, []);
  const [run] = await sql('SELECT id FROM ai_runs LIMIT 1');
  await sql(`INSERT INTO ai_steps (id, run_id, number, kind, cost, started_at) VALUES ($1, $2, 999, 'x', 10, now())`, [uuid(), run.id]);
  assert.equal((await c.post(`/projects/${p.id}/ai/runs`, request(p, 'x'))).body.code, 'AI_LIMIT');
  await sql('DELETE FROM ai_steps WHERE number = 999');
});

test('описания планов: кадры ушли малой модели, кривой ответ не роняет разбор, кредиты списаны', async () => {
  const { c, p } = await ready();
  const [job, paid] = [uuid(), uuid()];
  for (let n = 0; n < 3; n++) {
    await storage.put(`${assetPrefix(c.workspaceId, p.asset)}frames/${n}-0.jpg`, Buffer.from('jpg'), 'image/jpeg');
    await sql(`INSERT INTO media_segments (id, asset_id, kind, number, start_tick, end_tick, meta, version) VALUES ($1, $2, 'shot', $3, $4, $5, $6, 1)`, [uuid(), p.asset, n, n * S, (n + 1) * S, JSON.stringify({ frames: [`frames/${n}-0.jpg`] })]);
  }
  await sql(`INSERT INTO usage_ledger (id, workspace_id, metric, kind, amount, ref) VALUES ($1, $2, 'ai_credits', 'reserve', -5, $3)`, [uuid(), c.workspaceId, paid]);
  await sql(`INSERT INTO jobs (id, type, workspace_id, ref_id, status, project_id, created_by, input) VALUES ($1, 'describe', $2, $3, 'queued', $4, $5, $6)`, [job, c.workspaceId, p.asset, p.id, c.me.id, JSON.stringify({ paid })]);
  const note = (shot: number, who: string) => ({ shot, who, action: 'идёт', place: 'улица', size: 'wide', sign: '' });
  // Второй план с выдуманной крупностью, третьего нет. Во втором круге спрашиваем только о них.
  stub.script({ text: JSON.stringify({ shots: [note(0, 'мужчина'), { ...note(1, 'дом'), size: 'huge' }] }) }, { text: JSON.stringify({ shots: [note(1, 'дом')] }) });
  await queues[1]!.add('x', { jobId: job });
  await until('готово', async () => (await sql('SELECT status FROM jobs WHERE id = $1', [job]))[0].status === 'done');
  const rows = await sql(`SELECT text, meta FROM media_segments WHERE asset_id = $1 AND kind = 'shot' ORDER BY number`, [p.asset]);
  assert.deepEqual(rows.map((r: { text: string }) => r.text), ['мужчина. идёт. улица', 'дом. идёт. улица', '']);
  assert.equal(rows[2].meta.undescribed, true);
  assert.equal(stub.log.at(-1)!.vendor, 'anthropic');
  assert.equal((await sql('SELECT kind FROM usage_ledger WHERE ref = $1', [paid]))[0].kind, 'charge');
  assert.equal((await c.get(`/projects/${p.id}/ai/material`)).body.files[0].described, true);
  // Отзыв согласия удаляет описания.
  const [consent] = (await c.get(`/workspaces/${c.workspaceId}/ai/consents`)).body;
  await c.del(`/workspaces/${c.workspaceId}/ai/consents/${consent.id}`);
  assert.deepEqual((await sql(`SELECT text, meta ? 'who' AS who FROM media_segments WHERE asset_id = $1 AND kind = 'shot' ORDER BY number LIMIT 1`, [p.asset])), [{ text: '', who: false }]);
});

/** Поток событий, как его читает браузер. */
async function listen(c: Client) {
  const { port } = app.getHttpServer().address() as { port: number };
  const stopIt = new AbortController();
  streams.push(stopIt);
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/events`, { headers: { cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }, signal: stopIt.signal });
  const got: ServerEvent[] = [];
  void (async () => {
    let rest = '';
    for await (const b of res.body!.pipeThrough(new TextDecoderStream())) {
      rest += b;
      for (let i = rest.indexOf('\n\n'); i >= 0; i = rest.indexOf('\n\n')) { const block = rest.slice(0, i); rest = rest.slice(i + 2); if (block.startsWith('data: ')) got.push(JSON.parse(block.slice(6))); }
    }
  })().catch(() => {});
  return { got, close: () => stopIt.abort() };
}
