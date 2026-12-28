// Первым: он задаёт переменные окружения до загрузки кода api.
import { boot, Client, signUp, stop } from './helpers.js';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { CONSENT_VERSION, readTranscript, SPEECH_QUEUE, type AiJob, type ServerEvent } from '@editor/schema';
import { assetPrefix } from '@editor/storage';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { StorageService } from '../src/media/infra.js';

let app: NestExpressApplication;
let storage: StorageService;
let queue: Queue;
const python = process.env.PYTHON ?? 'python3';
const home = fileURLToPath(new URL('../../../worker-ai/', import.meta.url));
let worker: ChildProcess | null = null;
const log: string[] = [];
const wav = (() => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'speech-')), 'a.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=2', '-ac', '2', file]);
  return readFileSync(file);
})();

before(async () => {
  app = await boot();
  storage = app.get(StorageService);
  await storage.setup(['http://localhost:3000']);
  queue = new Queue(SPEECH_QUEUE, { connection: { url: process.env.REDIS_URL! } });
  await queue.obliterate({ force: true });
});
after(async () => {
  await stopWorker();
  await queue.obliterate({ force: true });
  await queue.close();
  await stop();
});

const sql = (q: string, p: unknown[] = []) => app.get(DataSource).query(q, p);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => Promise<T | undefined | false> | T | undefined | false): Promise<T> {
  for (let i = 0; i < 300; i++) { const r = await f(); if (r) return r; await wait(100); }
  throw new Error(`не дождались: ${what}\n${log.join('')}`);
}
async function startWorker() {
  worker = spawn(python, ['tests/fake_worker.py'], { cwd: home, env: { ...process.env, PYTHONPATH: home, AI_SEARCH: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  worker.stdout!.on('data', (b) => log.push(String(b)));
  worker.stderr!.on('data', (b) => log.push(String(b)));
  await until('воркер', async () => (await sql(`SELECT 1 FROM ai_services WHERE seen_at > now() - interval '1 minute'`)).length > 0);
}
async function stopWorker() {
  if (!worker) return;
  const gone = new Promise((r) => worker!.on('exit', r));
  worker.kill('SIGTERM');
  await gone;
  worker = null;
}
/** Готовый файл без обработки: тут проверяется речь, а не разбор. */
async function file(c: Client, projectId: string, name: string, body = wav): Promise<string> {
  const id = uuid();
  await sql(`INSERT INTO assets (id, workspace_id, name, size, status, kind, fingerprint) VALUES ($1, $2, $3, $4, 'ready', 'audio', $5)`, [id, c.workspaceId, name, body.length, id.replaceAll('-', '').padStart(64, '0')]);
  await storage.put(`${assetPrefix(c.workspaceId, id)}original`, body, 'audio/wav');
  await sql('INSERT INTO project_assets (project_id, asset_id) VALUES ($1, $2)', [projectId, id]);
  return id;
}
const project = async (c: Client) => (await c.post(`/workspaces/${c.workspaceId}/projects`, { name: 'П' })).body.id as string;

/** Поток событий, как его читает браузер. */
async function listen(c: Client) {
  const { port } = app.getHttpServer().address() as { port: number };
  const stop = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/events`, { headers: { cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }, signal: stop.signal });
  const got: ServerEvent[] = [];
  let ready = false;
  if (res.ok) void (async () => {
    let rest = '';
    for await (const b of res.body!.pipeThrough(new TextDecoderStream())) {
      rest += b;
      for (let i = rest.indexOf('\n\n'); i >= 0; i = rest.indexOf('\n\n')) {
        const block = rest.slice(0, i);
        rest = rest.slice(i + 2);
        if (block.includes('event: ready')) ready = true;
        else if (block.startsWith('data: ')) got.push(JSON.parse(block.slice(6)));
      }
    }
  })().catch(() => {});
  if (res.ok) await until('первая строка потока', () => ready);
  return { status: res.status, type: res.headers.get('content-type'), got, close: () => stop.abort() };
}

test('разрешение: без него ни одной задачи, внешний поставщик спрашивает отдельно, отзыв работает', async () => {
  const [c, other] = [await signUp(), await signUp()];
  const p = await project(c);
  const id = await file(c, p, 'a');
  const ask = (more = {}) => c.post(`/projects/${p}/ai/jobs`, { type: 'speech', assetIds: [id], ...more });
  const none = await ask();
  assert.deepEqual([none.status, none.body.code, none.body.details], [403, 'CONSENT_REQUIRED', { scope: 'speech' }]);
  const given = await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'speech', version: 1 });
  assert.deepEqual(given.body.map((x: { scope: string }) => x.scope), ['speech']);
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'speech', version: 1 });
  assert.equal((await c.get(`/workspaces/${c.workspaceId}/ai/consents`)).body.length, 1, 'двойное нажатие');
  // Сервис речи не запущен: редактор узнаёт об этом сразу, задача не висит.
  assert.deepEqual([(await ask()).body.code, (await c.get(`/projects/${p}/ai/speech`)).body], ['AI_DISABLED', { available: [], jobs: [], transcripts: [] }]);
  assert.deepEqual((await ask({ provider: 'scribe' })).body.details, { scope: 'speech_external' });
  assert.equal((await other.del(`/workspaces/${c.workspaceId}/ai/consents/${given.body[0].id}`)).status, 404);
  assert.equal((await other.get(`/projects/${p}/ai/speech`)).status, 404);
  assert.equal((await c.del(`/workspaces/${c.workspaceId}/ai/consents/${given.body[0].id}`)).status, 204);
  assert.equal((await ask()).body.code, 'CONSENT_REQUIRED');
  assert.equal((await sql('SELECT count(*)::int n FROM jobs'))[0].n, 0);
  assert.equal((await new Client().get('/events')).status, 401);
});

test('расшифровка: очередь, ход по SSE, файл слов, отказ, отмена, остановка воркера, удаление', { timeout: 120_000 }, async () => {
  const [c, other] = [await signUp(), await signUp()];
  const p = await project(c);
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'speech', version: 1 });
  await startWorker();
  const [a, b, silent] = [await file(c, p, 'a'), await file(c, p, 'b'), await file(c, p, 'c')];
  const [mine, foreign] = [await listen(c), await listen(other)];
  assert.equal(mine.type, 'text/event-stream; charset=utf-8');

  const ask = async (assetIds: string[], more = {}): Promise<AiJob[]> => { const r = await c.post(`/projects/${p}/ai/jobs`, { type: 'speech', assetIds, ...more }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
  assert.deepEqual((await c.get(`/projects/${p}/ai/speech`)).body.available, ['own']);
  assert.equal((await c.post(`/projects/${p}/ai/jobs`, { type: 'speech', assetIds: [uuid()] })).status, 404);
  const [[first], [same]] = [await ask([a]), await ask([a])];
  assert.equal(first!.id, same!.id, 'второе нажатие отдаёт ту же задачу');
  const status = async (id: string): Promise<AiJob> => (await c.get(`/projects/${p}/ai/jobs/${id}`)).body;
  await until('готово', async () => (await status(first!.id)).status === 'done');
  const { transcripts, jobs } = (await c.get(`/projects/${p}/ai/speech`)).body;
  assert.deepEqual([jobs, transcripts.length, transcripts[0].assetId, transcripts[0].language, transcripts[0].words, transcripts[0].speakers, transcripts[0].duration], [[], 1, a, 'ru', 2, 2, 480_000]);
  const words = readTranscript(await (await fetch(transcripts[0].url)).json());
  assert.deepEqual(words.words.map((w) => [w.text, w.from, w.speaker]), [['Привет,', 24_000, 0], ['мир', 144_000, 1]]);
  await until('события', () => mine.got.some((e) => e.id === first!.id && e.status === 'done'));
  assert.ok(mine.got.every((e) => e.workspaceId === c.workspaceId && e.type === "job.progress" && e.job === 'speech' && e.assetId === a));
  assert.equal(foreign.got.length, 0, 'чужие задачи не видны');

  // Повтор кладёт новый файл и убирает старый.
  const [next] = await ask([a]);
  await until('повтор', async () => (await status(next!.id)).status === 'done');
  const fresh = (await c.get(`/projects/${p}/ai/speech`)).body.transcripts[0];
  assert.equal(fresh.id, next!.id);
  assert.equal(await storage.size(`${assetPrefix(c.workspaceId, a)}speech-${first!.id}.json`), null);

  const [refused] = await ask([silent], { language: 'en' });
  assert.deepEqual([(await until('отказ', async () => { const j = await status(refused!.id); return j.status === 'failed' && j; })).error], ['NO_SPEECH']);

  // Отмена на ходу: следа не остаётся, файл можно расшифровать снова.
  const [slow] = await ask([b], { language: 'ky' });
  await until('пошла', async () => (await status(slow!.id)).progress > 0.05);
  assert.equal((await c.post(`/projects/${p}/ai/jobs/${slow!.id}/cancel`)).body.status, 'canceled');
  const [again] = await ask([b], { language: 'ky' });
  await until('снова пошла', async () => (await status(again!.id)).progress > 0.05);
  // Остановка сервера: задача вернулась в очередь, попытка не потрачена, доделывает следующий воркер.
  await stopWorker();
  assert.deepEqual((await sql('SELECT status, attempts FROM jobs WHERE id = $1', [again!.id]))[0], { status: 'queued', attempts: 0 });
  assert.deepEqual((await c.get(`/projects/${p}/ai/speech`)).body.available, [], 'сервис честно пропал');
  await startWorker();
  await until('доделал', async () => (await status(again!.id)).status === 'done');
  assert.equal((await status(slow!.id)).status, 'canceled');

  await sql('DELETE FROM assets WHERE id = $1', [a]);
  assert.equal((await sql('SELECT count(*)::int n FROM transcripts WHERE asset_id = $1', [a]))[0].n, 0);
  mine.close();
  foreign.close();
});

test('разбор для помощника: склейки, оценка, кадры и звук через настоящую очередь', async () => {
  const [c, other] = [await signUp(), await signUp()];
  const p = await project(c);
  const dir = mkdtempSync(path.join(tmpdir(), 'shots-'));
  const film = path.join(dir, 'a.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=2', '-f', 'lavfi', '-i', 'smptehdbars=s=320x180:r=25:d=3', '-f', 'lavfi', '-i', 'sine=f=300:d=5', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest', film]);
  const id = await file(c, p, 'a.mp4', readFileSync(film));
  await sql(`UPDATE assets SET kind = 'video' WHERE id = $1`, [id]);
  const url = `/projects/${p}/ai/material`;
  assert.equal((await c.post(url, { assetIds: [id], describe: false })).body.code, 'CONSENT_REQUIRED');
  await c.post(`/workspaces/${c.workspaceId}/ai/consents`, { scope: 'analysis', version: CONSENT_VERSION });
  if (!worker) await startWorker();
  await until('сервис разбора', async () => (await c.get(url)).body.available);
  assert.equal((await other.post(url, { assetIds: [id], describe: false })).status, 404);
  assert.equal((await c.post(url, { assetIds: [id], describe: false })).status, 200);
  await until('разбор', async () => (await c.get(url)).body.files[0].shots);
  const shots = (await c.get(`/projects/${p}/ai/shots`)).body;
  assert.deepEqual(shots.map((s: { from: number; to: number; cut: boolean }) => [Math.round(s.from / 9600), Math.round(s.to / 9600), s.cut]), [[0, 50, true], [50, 125, true]]);
  const [{ meta }] = await sql(`SELECT meta FROM media_segments WHERE asset_id = $1 AND kind = 'shot' ORDER BY number LIMIT 1`, [id]);
  assert.ok((await storage.bytes(`${assetPrefix(c.workspaceId, id)}${meta.frames[0]}`))!.length > 500);
  assert.ok((await sql(`SELECT 1 FROM media_segments WHERE asset_id = $1 AND kind = 'sound'`, [id])).length > 0);
  // Отзыв согласия удаляет собранное вместе с кадрами.
  const [consent] = (await c.get(`/workspaces/${c.workspaceId}/ai/consents`)).body;
  await c.del(`/workspaces/${c.workspaceId}/ai/consents/${consent.id}`);
  assert.deepEqual((await c.get(`/projects/${p}/ai/shots`)).body, []);
  assert.equal(await storage.bytes(`${assetPrefix(c.workspaceId, id)}${meta.frames[0]}`), null);
});
