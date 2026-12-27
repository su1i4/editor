import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { MEDIA_QUEUE, parseWaveform, ticksToSeconds, type AssetMeta } from '@editor/schema';
import { Storage } from '@editor/storage';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { v7 } from './uuid.js';
import { startMediaWorker } from '../src/worker.js';
import { CASES, type Case } from './corpus.js';

/** Таблицы создаёт api, поэтому его тесты должны пройти раньше. В pnpm test такой порядок задан в turbo.json. */
/** Быстрый набор идёт в CI. Полный, больше 200 файлов: CORPUS=full pnpm --filter @editor/worker-media test */
const full = process.env.CORPUS === 'full';
const wanted = CASES.filter((c) => full || c.quick);

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://editor:editor@localhost:5433/editor_test';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
if (!new URL(DATABASE_URL).pathname.endsWith('_test')) throw new Error('Имя тестовой базы должно заканчиваться на _test');

const storage = new Storage({
  endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000', region: 'us-east-1', bucket: 'editor-test',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? 'editor', secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? 'editor-local-secret',
});
const db = new Pool({ connectionString: DATABASE_URL });
const queue = new Queue(MEDIA_QUEUE, { connection: { url: REDIS_URL } });
const dir = mkdtempSync(path.join(tmpdir(), 'corpus-'));
const user = v7();
const workspace = v7();
const lines: string[] = [];
let media: ReturnType<typeof startMediaWorker>;
const boot = () => (media = startMediaWorker({ db, storage, redisUrl: REDIS_URL, concurrency: 2, log: (l) => lines.push(l) }));

// ---------- изготовление файлов ----------

const made = new Map<string, string>();
/** Имя на диске нейтральное: формат должен узнаваться по содержимому, а не по расширению. */
function make(c: Case): string {
  const ready = made.get(c.name);
  if (ready) return ready;
  const file = path.join(dir, `${made.size}${path.extname(c.name)}`);
  made.set(c.name, file);
  const source = c.from ? make(CASES.find((x) => x.name === c.from)!) : null;
  const sh = (args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const split = (s: string) => s.split(' ').filter(Boolean).map((x) => x.replace(/^select='(.*)'$/, 'select=$1').replace(/,/g, (m, i, all: string) => (all.startsWith('select=') ? '\\,' : m)));
  if (c.raw !== undefined) writeFileSync(file, c.raw);
  else if (c.py) execFileSync('python3', ['-c', `OUT=${JSON.stringify(file)}\n${c.py}`]);
  else if (source && c.mangle) writeFileSync(file, c.mangle(Buffer.from(readFileSync(source))));
  else if (source && c.cut) writeFileSync(file, readFileSync(source).subarray(0, Math.floor(statSync(source).size * c.cut)));
  else if (source && c.name.startsWith('rotate-')) sh(['-display_rotation', String(-Number(c.name.split(/[-.]/)[1])), '-i', source, ...split(c.cmd!), file]);
  else if (source) sh(['-i', source, ...split(c.cmd!), file]);
  else sh([...split(c.cmd!), file]);
  return file;
}

type Result = { status: string; error_code: string | null; kind: string | null; meta: AssetMeta | null; files: Record<string, { key: string; meta: any }> };

async function submit(file: string, name: string): Promise<string> {
  const id = v7();
  const { size } = statSync(file);
  await storage.uploadFile(`assets/${workspace}/${id}/original`, file, 'application/octet-stream');
  await db.query(`INSERT INTO assets (id, workspace_id, created_by, name, size, fingerprint, status) VALUES ($1, $2, $3, $4, $5, '', 'queued')`, [id, workspace, user, name, size]);
  await db.query(`INSERT INTO jobs (id, type, workspace_id, ref_id, status) VALUES ($1, 'media', $2, $1, 'queued')`, [id, workspace]);
  await queue.add('media', { jobId: id }, { jobId: id, attempts: 2, backoff: 200, removeOnComplete: true, removeOnFail: true });
  return id;
}

async function result(id: string, ms = 240_000): Promise<Result> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const { rows } = await db.query(
      `SELECT a.status, a.error_code, a.kind, a.meta, coalesce(json_object_agg(d.kind, json_build_object('key', d.storage_key, 'meta', d.meta)) FILTER (WHERE d.kind IS NOT NULL), '{}') AS files
       FROM assets a LEFT JOIN asset_derivatives d ON d.asset_id = a.id WHERE a.id = $1 GROUP BY a.id`, [id]);
    if (['ready', 'failed'].includes(rows[0]?.status)) return rows[0];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Не дождались. Лог: ${lines.slice(-5).join('\n')}`);
}

async function fetchTo(key: string, name: string): Promise<string> {
  const file = path.join(dir, name);
  const chunks: Buffer[] = [];
  for await (const c of await storage.read(key)) chunks.push(c as Buffer);
  writeFileSync(file, Buffer.concat(chunks));
  return file;
}
const ffprobe = (file: string, ...args: string[]) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', ...args, '-of', 'json', file]).toString());

async function check(c: Case, id: string): Promise<void> {
  const r = await result(id);
  const e = c.expect;
  if (e.error) {
    assert.equal(r.status, 'failed');
    assert.ok([e.error].flat().includes(r.error_code as never), `причина ${r.error_code}`);
    return;
  }
  assert.equal(r.status, 'ready', `${r.error_code}: ${lines.findLast((l) => l.includes(id)) ?? ''}`);
  if (e.kind) assert.equal(r.kind, e.kind);
  const meta = r.meta!;
  if (e.size) assert.deepEqual([meta.video!.width, meta.video!.height], e.size, 'размер');
  if (e.fps) assert.ok(Math.abs(meta.video!.fps!.num / meta.video!.fps!.den - e.fps) < 0.02, `fps ${JSON.stringify(meta.video!.fps)}`);
  if (e.mezzanine !== undefined) assert.equal('mezzanine' in r.files, e.mezzanine, 'мезонин');
  if (e.audio !== undefined) assert.equal('waveform' in r.files, e.audio, 'волна');
  for (const [k, v] of Object.entries(e.meta ?? {})) assert.deepEqual((meta as any)[k] ?? (meta.video as any)?.[k], v, k);
  if (e.seconds) assert.ok(Math.abs(ticksToSeconds(meta.duration!) - e.seconds) < 0.15, `длина ${ticksToSeconds(meta.duration!)}`);

  const proxy = await fetchTo(r.files.proxy!.key, `${id}-proxy`);
  const p = ffprobe(proxy, '-show_streams', '-show_format');
  const vs = p.streams.find((s: any) => s.codec_type === 'video');
  if (r.kind === 'image') {
    assert.ok(Math.max(vs.width, vs.height) <= 1280);
    assert.ok(Math.abs(vs.width / vs.height / (meta.video!.width / meta.video!.height) - 1) < 0.01, 'фото повёрнуто неверно');
    assert.equal(meta.duration, undefined);
  }
  if (r.kind === 'video') {
    assert.deepEqual([vs.codec_name, vs.pix_fmt, vs.has_b_frames, vs.color_space, vs.color_transfer], ['h264', 'yuv420p', 0, 'bt709', 'bt709']);
    assert.ok(Math.max(vs.width, vs.height) <= 1280 && vs.width % 2 === 0 && vs.height % 2 === 0);
    assert.ok(Math.abs(vs.width / vs.height / (meta.video!.width / meta.video!.height) - 1) < 0.08 || Math.min(vs.width, vs.height) < 100, 'пропорции');
    const keys = ffprobe(proxy, '-select_streams', 'v', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time').frames.map((f: any) => Number(f.pts_time));
    const ends = [...keys.slice(1), Number(vs.duration)];
    keys.forEach((k: number, i: number) => assert.ok(ends[i]! - k <= 0.66, `ключевой кадр через ${ends[i]! - k}`));
    if (meta.video!.fps && !meta.video!.variableFps && e.fps) {
      const times = ffprobe(proxy, '-select_streams', 'v', '-show_entries', 'packet=pts').packets.map((x: any) => Number(x.pts));
      const step = (240_000 * meta.video!.fps.den) / meta.video!.fps.num;
      times.forEach((t: number, i: number) => assert.ok(Math.abs(t - times[0] - i * step) <= 240, `кадр ${i}: ${t}`));
    }
    const s = r.files.sprite!.meta;
    const image = ffprobe(await fetchTo(r.files.sprite!.key, `${id}-sprite`), '-show_streams').streams[0];
    assert.deepEqual([image.width, image.height], [s.columns * s.width, s.rows * s.height], 'спрайт');
    assert.ok(await storage.size(r.files.poster!.key));
  }
  if (r.files.waveform) {
    const wave = parseWaveform(new Uint8Array(readFileSync(await fetchTo(r.files.waveform.key, `${id}-wave`))).buffer);
    const seconds = (wave.levels[0]!.count * 256) / wave.sampleRate;
    const track = Number(p.streams.find((x: any) => x.codec_type === 'audio').duration);
    assert.ok(Math.abs(seconds - track) < 0.12, `волна ${seconds} с, звук ${track} с`);
    assert.ok(Math.max(...wave.levels[0]!.data) > 200, 'волна не пустая');
  }
  if (r.files.mezzanine && r.kind === 'video') {
    const m = ffprobe(await fetchTo(r.files.mezzanine.key, `${id}-mezz`), '-show_streams').streams.find((x: any) => x.codec_type === 'video');
    assert.ok(['h264', 'hevc'].includes(m.codec_name));
  }
}

before(async () => {
  mkdirSync(dir, { recursive: true });
  await storage.setup(['http://localhost:3000']);
  await queue.obliterate({ force: true });
  await db.query(`INSERT INTO users (id, email, password_hash, name, locale) VALUES ($1, $2, '', 'x', 'ru')`, [user, `${user}@test.kg`]);
  await db.query(`INSERT INTO workspaces (id, name, owner_id, personal) VALUES ($1, 'x', $2, true)`, [workspace, user]);
  boot();
});
after(async () => {
  await media.stop();
  await queue.close();
  await db.query('DELETE FROM workspaces WHERE id = $1', [workspace]);
  await db.query('DELETE FROM users WHERE id = $1', [user]);
  await db.end();
  rmSync(dir, { recursive: true, force: true });
});

test(`набор из ${wanted.length} файлов`, async (t) => {
  const ids = new Map<Case, string>();
  const broken: string[] = [];
  for (const c of wanted) {
    try {
      ids.set(c, await submit(make(c), c.name));
    } catch (e) {
      broken.push(`${c.name}: ${String((e as any).stderr ?? e).slice(0, 300)}`);
    }
  }
  assert.deepEqual(broken, [], 'не удалось изготовить');
  for (const [c, id] of ids) await t.test(c.name, () => check(c, id));
});

test('повтор задачи безопасен, остановка воркера возвращает её в очередь', async () => {
  const file = make({ name: 'slow.mp4', cmd: '-f lavfi -i testsrc2=s=1920x1080:r=30:d=12 -c:v libx264 -preset ultrafast -pix_fmt yuv420p', expect: {} });
  const id = await submit(file, 'slow.mp4');
  const status = async () => (await db.query('SELECT status, attempts FROM jobs WHERE id = $1', [id])).rows[0];
  while ((await status()).status !== 'running') await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 700));
  await media.stop();
  assert.deepEqual(await status(), { status: 'queued', attempts: 0 });
  boot();
  assert.equal((await result(id)).status, 'ready');
  await queue.add('media', { jobId: id }, { jobId: id });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await status()).attempts, 1, 'готовую задачу второй раз не делаем');
});

test('файл удалили во время обработки: в хранилище ничего не остаётся', async () => {
  const id = await submit(make({ name: 'slow.mp4', expect: {} }), 'x');
  while ((await db.query(`SELECT 1 FROM assets WHERE id = $1 AND kind IS NOT NULL`, [id])).rowCount === 0) await new Promise((r) => setTimeout(r, 10));
  await db.query('DELETE FROM assets WHERE id = $1', [id]);
  while ((await queue.getActiveCount()) > 0) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await storage.size(`assets/${workspace}/${id}/original`), null);
  assert.equal(await storage.size(`assets/${workspace}/${id}/proxy.mp4`), null);
});

test('временные папки убраны', () => {
  assert.ok(existsSync(dir));
  const left = execFileSync('sh', ['-c', `ls -d ${tmpdir()}/editor-media-* 2>/dev/null || true`]).toString().trim();
  assert.equal(left, '');
});
