import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID as uuid } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createProjectDoc, defaultGraphic, defaultShape, defaultStyle, defaultText, presetAnim, solid, defaultExport, FRAMES_QUEUE, RENDER_QUEUE, type ExportSettings, type ProjectDoc } from '@editor/schema';
import { fontPrefix, Storage } from '@editor/storage';
import { addCaptionTrack, addEffect, addGraphic, addMedia, addTransition, execute, freezeFrame, placeClips, setKeys, setLayout, setStrip, setFade, setProperty, setSound, setSpeedCurve, setTime, sourceAt } from '@editor/timeline';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { startRenderWorker } from '../src/worker.js';

/** Нужны Chrome и FFmpeg. Таблицы создаёт api, его тесты идут раньше. */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://editor:editor@localhost:5433/editor_test';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
if (!new URL(DATABASE_URL).pathname.endsWith('_test')) throw new Error('Имя тестовой базы должно заканчиваться на _test');

const storage = new Storage({
  endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000', region: 'us-east-1', bucket: 'editor-test',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? 'editor', secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? 'editor-local-secret',
});
const db = new Pool({ connectionString: DATABASE_URL });
const queue = new Queue(RENDER_QUEUE, { connection: { url: REDIS_URL } });
const dir = mkdtempSync(path.join(tmpdir(), 'render-test-'));
const [user, workspace, project] = [uuid(), uuid(), uuid()];
const F = 8000; // кадр при 30 к/с
const lines: string[] = [];
let worker: ReturnType<typeof startRenderWorker>;
let doc: ProjectDoc;
const boot = () => (worker = startRenderWorker({
  db, storage, redisUrl: REDIS_URL, concurrency: 1, log: (l) => lines.push(l),
  browser: { ...(process.env.CHROME_PATH ? { chromePath: process.env.CHROME_PATH } : {}), gpu: false, sandbox: false },
}));
const ff = (...a: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...a], { maxBuffer: 1 << 28 });

/** Яркость кадра говорит его номер: 40 + 10 × (номер mod 20). */
const luma = (n: number) => 40 + (n % 20) * 10;

before(async () => {
  await queue.obliterate({ force: true });
  await storage.setup(['http://localhost:3000']);
  await db.query(`INSERT INTO users (id, email, password_hash, name, locale) VALUES ($1, $2, '', 'x', 'ru')`, [user, `${user}@test.kg`]);
  await db.query(`INSERT INTO workspaces (id, name, owner_id, personal) VALUES ($1, 'x', $2, false)`, [workspace, user]);
  await db.query(`INSERT INTO projects (id, workspace_id, name, summary, doc_seq) VALUES ($1, $2, 'x', '{}', 1)`, [project, workspace]);
  doc = createProjectDoc({ sequenceName: 's', preset: 'youtube1080', frameRate: '30' });
  for (const [id, hz, cr] of [['a', 440, 128], ['b', 880, 150]] as const) {
    const file = path.join(dir, `${id}.mp4`);
    ff('-f', 'lavfi', '-i', `color=black:s=640x360:r=30:d=22,geq=lum='40+mod(N,20)*10':cb=128:cr=${cr},format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`, '-f', 'lavfi', '-i', `sine=f=${hz}:r=44100:d=22`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'aac', file);
    const assetId = uuid();
    await storage.uploadFile(`assets/${workspace}/${assetId}/original`, file, 'application/octet-stream');
    await db.query(`INSERT INTO assets (id, workspace_id, created_by, name, size, fingerprint, status) VALUES ($1, $2, $3, $4, $5, '', 'ready')`, [assetId, workspace, user, id, statSync(file).size]);
    doc = execute(doc, addMedia, { id, assetId, name: id, kind: 'video', hasAudio: true, duration: 660 * F, interpretation: {} }, id);
  }
  const sequenceId = doc.sequenceOrder[0]!;
  const [V1, , , A1] = doc.sequences[sequenceId]!.trackOrder as [string, string, string, string];
  const put = (at: number, ref: string, from: number, len: number, speed: number) => {
    const clip = { mediaRefId: ref, sourceIn: from * F, duration: len * F, speed };
    doc = execute(doc, placeClips, { sequenceId, at: at * F, mode: 'overwrite', clips: [{ ...clip, trackId: V1, audio: false }, { ...clip, trackId: A1, audio: true }] }, `c${at}`);
  };
  put(0, 'a', 7, 500, 1);
  put(500, 'b', 3, 60, 2);
  boot();
});
after(async () => {
  await worker.stop();
  await queue.close();
  await db.query('DELETE FROM workspaces WHERE id = $1', [workspace]);
  await db.end();
  rmSync(dir, { recursive: true, force: true });
});

async function submit(settings: Partial<ExportSettings> & { format: ExportSettings['format'] }, from: number, to: number, document: ProjectDoc = doc): Promise<string> {
  const id = uuid();
  await db.query(
    `INSERT INTO exports (id, workspace_id, project_id, created_by, runner, name, status, settings, sequence_id, range_from, range_to, doc_version, document)
     VALUES ($1, $2, $3, $4, 'server', 'x', 'queued', $5, $6, $7, $8, 1, $9)`,
    [id, workspace, project, user, defaultExport({ width: 640, height: 360, ...settings }), document.sequenceOrder[0], from * F, to * F, JSON.stringify(document)],
  );
  await queue.add(RENDER_QUEUE, { exportId: id }, { jobId: id, attempts: 2, backoff: 200, removeOnComplete: true, removeOnFail: true });
  return id;
}
const row = async (id: string) => (await db.query('SELECT * FROM exports WHERE id = $1', [id])).rows[0];
async function finished(id: string) {
  for (let i = 0; i < 1200; i++) {
    const r = await row(id);
    if (!['queued', 'running'].includes(r.status)) return r;
    await new Promise((x) => setTimeout(x, 200));
  }
  throw new Error(`не дождались: ${lines.slice(-5).join('\n')}`);
}
async function download(key: string, name: string): Promise<string> {
  const file = path.join(dir, name);
  const parts: Buffer[] = [];
  for await (const p of await storage.read(key)) parts.push(p as Buffer);
  writeFileSync(file, Buffer.concat(parts));
  return file;
}
/** Средняя яркость и Cr каждого кадра. */
function levels(file: string): [number, number][] {
  const raw = ff('-i', file, '-vf', 'crop=320:180,scale=2:2,format=yuv444p', '-f', 'rawvideo', '-').valueOf() as Buffer;
  return Array.from({ length: raw.length / 12 }, (_, i) => [raw[i * 12]!, raw[i * 12 + 8]!]);
}
/** Частота звука на отрезке по числу переходов через ноль. */
function pitch(file: string, from: number, seconds: number): number {
  const raw = ff('-ss', String(from), '-t', String(seconds), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-') as Buffer;
  let n = 0;
  for (let i = 2; i < raw.length; i += 2) if (raw.readInt16LE(i - 2) < 0 && raw.readInt16LE(i) >= 0) n++;
  return n / (raw.length / 2 / 48000);
}

test('H.264 из двух кусков: каждый кадр на месте, скорость, звук, длина', { timeout: 280_000 }, async () => {
  const r = await finished(await submit({ format: 'h264' }, 0, 560));
  assert.equal(r.status, 'done', lines.join('\n'));
  assert.equal(r.document, null, 'копия проекта больше не нужна');
  const file = await download(r.storage_key, 'full.mp4');
  assert.equal(Number(r.size), statSync(file).size);
  const got = levels(file);
  assert.equal(got.length, 560);
  got.forEach(([y, cr], i) => {
    const [want, red] = i < 500 ? [luma(i + 7), 128] : [luma(3 + (i - 500) * 2), 150];
    assert.ok(Math.abs(y - want) <= (want > 210 ? 8 : 4), `кадр ${i}: яркость ${y}, ждали ${want}`);
    // Ярче 190 красный канал уже упирается в потолок RGB.
    assert.ok(want > 190 || Math.abs(cr - red) <= 6, `кадр ${i}: цвет ${cr}, ждали ${red}`);
  });
  const tag = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=color_range,color_space,color_transfer,color_primaries', '-of', 'csv=p=0', file]).toString().trim();
  assert.equal(tag, 'tv,bt709,bt709,bt709', 'метка цвета');
  // Шаг между кадрами ровный и на стыке кусков.
  const pts = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts', '-of', 'csv=p=0', file]).toString().trim().split('\n').map((x) => parseInt(x)).sort((a, b) => a - b);
  assert.equal(new Set(pts.slice(1).map((p, i) => p - pts[i]!)).size, 1);
  assert.ok(Math.abs(pitch(file, 5, 2) - 440) < 3);
  assert.ok(Math.abs(pitch(file, 14.5, 1) - 440) < 3, 'на стыке кусков');
  assert.ok(Math.abs(pitch(file, 17, 1.4) - 880) < 9, 'на скорости 2x высота звука та же');
});

test('HEVC, AV1 и WebM с прозрачностью: диапазон, частота кадров, поля', { timeout: 280_000 }, async () => {
  for (const [format, more, name] of [['hevc', { width: 360, height: 640 }, 'h.mp4'], ['av1', { fps: { num: 15, den: 1 } }, 'a.mp4'], ['vp9', { alpha: true, rate: 'vbr', mbps: 1 }, 'v.webm']] as const) {
    const r = await finished(await submit({ format, ...more } as never, 40, 70));
    assert.equal(r.status, 'done', `${format}\n${lines.join('\n')}`);
    const file = await download(r.storage_key, name);
    if (format === 'hevc') {
      const top = (ff('-i', file, '-vf', 'crop=360:100:0:0,scale=1:1,format=gray', '-frames:v', '1', '-f', 'rawvideo', '-') as Buffer)[0]!;
      assert.ok(top < 20, `сверху чёрное поле, а там ${top}`);
      assert.ok(Math.abs(levels(file)[0]![0] - luma(47)) <= 5);
    }
    if (format === 'av1') assert.equal(levels(file).length, 15);
    if (format === 'vp9') {
      const alpha = ff('-c:v', 'libvpx-vp9', '-i', file, '-vf', 'extractplanes=a,scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-') as Buffer;
      assert.ok(alpha[0]! > 250);
    }
  }
});

test('нет исходника: понятный отказ без повторов', { timeout: 60_000 }, async () => {
  const broken = structuredClone(doc);
  broken.mediaRefs.a!.assetId = uuid();
  const r = await finished(await submit({ format: 'h264' }, 0, 30, broken));
  assert.deepEqual([r.status, r.error_code, r.attempts], ['failed', 'MEDIA_MISSING', 1], lines.join('\n'));
  // В журнале всё для разбора: кадр, слои, видеокарта, память. Подписанных ссылок там нет.
  const silent = await finished(await submit({ format: 'h264', sound: false }, 0, 30, broken));
  const log = lines.find((l) => l.includes(silent.id) && l.includes('"where"'))!;
  const story = JSON.parse(log.slice(log.indexOf('\n')));
  assert.deepEqual([story.where.frame, story.where.layers.length > 0, !!story.where.adapter.vendor, story.memoryMb.renderer > 20, story.machine.freeMb > 0, story.frames.total], [0, true, true, true, true, 30]);
  assert.ok(!/X-Amz-Signature=[0-9a-f]/.test(log));
});

test('отмена, упавший Chrome, остановка воркера', { timeout: 280_000 }, async () => {
  const running = async (id: string) => { while ((await row(id)).progress < 0.05) await new Promise((r) => setTimeout(r, 100)); };
  const canceled = await submit({ format: 'h264' }, 0, 560);
  await running(canceled);
  await db.query(`UPDATE exports SET status = 'canceled' WHERE id = $1`, [canceled]);
  const next = await submit({ format: 'h264' }, 0, 300);
  await running(next);
  assert.equal((await row(canceled)).storage_key, null);
  execFileSync('pkill', ['-KILL', '-f', '[p]uppeteer_dev_chrome_profile']);
  await new Promise((r) => setTimeout(r, 4000));
  assert.ok(lines.some((l) => l.includes(next) && /сигнал SIGKILL/.test(l) && /"done": \d+/.test(l)), 'падение Chrome описано в журнале');
  // Остановка посреди работы: задача вернулась в очередь и доделалась следующим воркером.
  await worker.stop();
  assert.equal((await row(next)).status, 'queued');
  boot();
  const r = await finished(next);
  assert.equal(r.status, 'done', lines.join('\n'));
  assert.equal(levels(await download(r.storage_key, 'again.mp4')).length, 300);
  assert.equal((await row(canceled)).status, 'canceled');
});

test('эффекты, ключи и LUT на сервере: значение на каждом кадре, в том числе после стыка кусков', { timeout: 280_000 }, async () => {
  const sequenceId = doc.sequenceOrder[0]!;
  const [V1] = doc.sequences[sequenceId]!.trackOrder;
  const id = Object.values(doc.sequences[sequenceId]!.items).find((i) => i.trackId === V1 && i.start === 0)!.id;
  const lut = uuid();
  await db.query('INSERT INTO luts (id, workspace_id, name, cube) VALUES ($1, $2, $3, $4)', [lut, workspace, 'x', 'LUT_1D_SIZE 2\n1 1 1\n0 0 0']);
  let d = execute(doc, addEffect, { sequenceId, ids: [id], type: 'lut' });
  const e = () => d.sequences[sequenceId]!.items[id]!.effects[0]!;
  d = execute(d, setProperty, { sequenceId, ids: [id], path: ['effects', e().id, 'params', 'lut'], value: lut, at: 0 });
  // Негатив включается ровно на кадре 460: это внутри второго куска.
  d = execute(d, setKeys, { sequenceId, itemId: id, path: ['effects', e().id, 'amount'], keys: [{ t: 0, v: 0, interp: 'hold' }, { t: 460 * F, v: 1, interp: 'hold' }] });
  const r = await finished(await submit({ format: 'h264' }, 0, 470, d));
  assert.equal(r.status, 'done', lines.join('\n'));
  levels(await download(r.storage_key, 'fx.mp4')).forEach(([y], i) => {
    const plain = luma(i + 7);
    const want = i < 460 ? plain : 16 + 219 * (1 - (plain - 16) / 219);
    assert.ok(Math.abs(y - want) <= 6, `кадр ${i}: ${y}, ждали ${want}`);
  });
});

/** Громкость отрезка, дБ. */
function level(file: string, from: number, seconds: number): number {
  const raw = ff('-ss', String(from), '-t', String(seconds), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-') as Buffer;
  let sum = 0;
  for (let i = 0; i < raw.length; i += 4) sum += raw.readFloatLE(i) ** 2;
  return 10 * Math.log10(sum / (raw.length / 4) + 1e-12);
}

test('звук на сервере: высота тона, фильтр, ключи громкости и затухание', { timeout: 280_000 }, async () => {
  const sequenceId = doc.sequenceOrder[0]!;
  const id = Object.values(doc.sequences[sequenceId]!.items).find((i) => i.audio && i.start === 0)!.id;
  let d = execute(doc, setSound, { sequenceId, ids: [id], pitch: 12 });
  d = execute(d, setKeys, { sequenceId, itemId: id, path: ['audio', 'gain'], keys: [{ t: 0, v: 1, interp: 'hold' }, { t: 460 * F, v: 0.1, interp: 'hold' }] });
  const high = await finished(await submit({ format: 'h264' }, 0, 500, d));
  const cut = execute(execute(d, addEffect, { sequenceId, ids: [id], type: 'lowpass' }), setFade, { sequenceId, ids: [id], edge: 'in', duration: 60 * F });
  const e = cut.sequences[sequenceId]!.items[id]!.effects.at(-1)!;
  const low = await finished(await submit({ format: 'h264' }, 0, 500, execute(cut, setProperty, { sequenceId, ids: [id], path: ['effects', e.id, 'params', 'freq'], value: 200, at: 0 })));
  assert.deepEqual([high.status, low.status], ['done', 'done'], lines.join('\n'));
  const [a, b] = [await download(high.storage_key, 'hi.mp4'), await download(low.storage_key, 'lo.mp4')];
  for (const at of [1, 7, 14]) assert.ok(Math.abs(pitch(a, at, 1) - 880) < 6, `высота на ${at} с: ${pitch(a, at, 1)}`);
  assert.ok(Math.abs(level(a, 14, 1) - level(a, 15.6, 0.8) - 20) < 1, `ключ громкости: ${level(a, 14, 1)} и ${level(a, 15.6, 0.8)}`);
  assert.ok(level(a, 7, 1) - level(b, 7, 1) > 20, `срез верха: ${level(a, 7, 1)} и ${level(b, 7, 1)}`);
  assert.ok(level(b, 0.05, 0.1) < level(b, 7, 1) - 15, `нарастание: ${level(b, 0.05, 0.1)}`);
});

test('микшер и 5.1 на сервере: шесть каналов, каждый со своим звуком', { timeout: 280_000 }, async () => {
  const sequenceId = doc.sequenceOrder[0]!;
  const strip = Object.values(doc.sequences[sequenceId]!.tracks).find((t) => t.name === 'A1')!.id;
  let d = execute(doc, setLayout, { sequenceId, layout: '5.1' });
  d = execute(d, setStrip, { sequenceId, strip, param: 'depth', value: 0.5, at: 0 });
  d = execute(d, setStrip, { sequenceId, strip, param: 'gain', value: 0.5, at: 0 });
  const [wide, plain] = [await finished(await submit({ format: 'h264' }, 0, 120, d)), await finished(await submit({ format: 'h264' }, 0, 120, doc))];
  assert.deepEqual([wide.status, plain.status], ['done', 'done'], lines.join('\n'));
  const [a, b] = [await download(wide.storage_key, 'wide.mp4'), await download(plain.storage_key, 'plain.mp4')];
  const channel = (file: string, c: number) => {
    const raw = ff('-ss', '1', '-t', '2', '-i', file, '-vn', '-af', `pan=mono|c0=c${c}`, '-ar', '48000', '-f', 'f32le', '-') as Buffer;
    let sum = 0;
    for (let i = 0; i < raw.length; i += 4) sum += raw.readFloatLE(i) ** 2;
    return 10 * Math.log10(sum / (raw.length / 4) + 1e-12);
  };
  const front = channel(b, 0);
  const got = [0, 1, 2, 3, 4, 5].map((c) => channel(a, c) - front);
  // Ручка вдвое тише (−6 дБ), половина хода назад делит мощность поровну (−3 дБ). Центр и сабвуфер молчат.
  for (const c of [0, 1, 4, 5]) assert.ok(Math.abs(got[c]! + 9.03) < 0.7, `канал ${c}: ${got}`);
  for (const c of [2, 3]) assert.ok(got[c]! < -40, `канал ${c}: ${got}`);
});

test('переход, кривая скорости, стоп-кадр и смешивание на сервере', { timeout: 280_000 }, async () => {
  const sequenceId = doc.sequenceOrder[0]!;
  const [V1, , , A1] = doc.sequences[sequenceId]!.trackOrder as [string, string, string, string];
  let d = structuredClone(doc);
  d.sequences[sequenceId]!.items = {};
  let n = 0;
  const run = (c: Parameters<typeof execute>[1], a: object) => { d = execute(d, c, { sequenceId, ...a } as never, `t${n++}`); };
  const put = (at: number, ref: string, from: number, len: number) => run(placeClips, { at: at * F, mode: 'overwrite', clips: [V1, A1].map((trackId, i) => ({ mediaRefId: ref, sourceIn: from * F, duration: len * F, trackId, audio: i === 1 })) });
  const items = () => Object.values(d.sequences[sequenceId]!.items);
  const on = (track: string, start: number) => items().find((i) => i.trackId === track && i.start === start * F)!;
  put(0, 'a', 100, 60);
  put(60, 'b', 3, 60); // за началом клипа b только три кадра материала
  put(120, 'a', 0, 60);
  run(addTransition, { cuts: [{ trackId: V1, fromItemId: on(V1, 0).id, toItemId: on(V1, 60).id }], type: 'film', duration: 20 * F, align: 'center', missing: 'repeat' });
  run(addTransition, { cuts: [{ trackId: A1, fromItemId: on(A1, 0).id, toItemId: on(A1, 60).id }], type: 'constantPower', duration: 20 * F, align: 'center', missing: 'repeat' });
  run(setSpeedCurve, { ids: [on(V1, 120).id, on(A1, 120).id], keys: [{ t: 0, v: 1, interp: 'linear' }, { t: 60 * F, v: 3, interp: 'linear' }] });
  run(freezeFrame, { ids: [on(V1, 120).id, on(A1, 120).id], at: 150 * F, duration: 10 * F });
  put(190, 'a', 200, 40);
  run(setSpeedCurve, { ids: [on(V1, 190).id, on(A1, 190).id], keys: [{ t: 0, v: 0.5, interp: 'hold' }] });
  run(setTime, { ids: [on(V1, 190).id], interpolation: 'blend' });

  const r = await finished(await submit({ format: 'h264' }, 0, 230, d));
  assert.equal(r.status, 'done', lines.join('\n'));
  const file = await download(r.storage_key, 'time.mp4');
  const got = levels(file);
  assert.equal(got.length, 230);
  const lin = (y: number) => { const x = (y - 16) / 219; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const enc = (x: number) => 16 + 219 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
  got.forEach(([y], i) => {
    const item = items().find((x) => x.trackId === V1 && x.start <= i * F && x.start + x.duration > i * F)!;
    let want: number;
    if (i >= 50 && i < 70) { const p = (i - 50 + 0.5) / 20; want = enc(lin(luma(100 + i)) * (1 - p) + lin(luma(Math.max(0, 3 + i - 60))) * p); }
    else if (i >= 190) { const s = 200 + (i - 190) / 2; want = s % 1 ? enc((lin(luma(Math.floor(s))) + lin(luma(Math.ceil(s)))) / 2) : luma(s); }
    else want = luma(Math.floor(sourceAt(item, i * F) / F + 1e-6));
    assert.ok(Math.abs(y - want) <= (want > 205 ? 9 : 5), `кадр ${i}: ${y}, ждали ${want}`);
  });
  assert.ok(Math.abs(pitch(file, 0.2, 1) - 440) < 4);
  assert.ok(Math.abs(pitch(file, 4.2, 0.7) - 440) < 12, `кривая скорости держит высоту: ${pitch(file, 4.2, 0.7)}`);
  // Под переходом слышны обе ноты, под стоп-кадром тишина.
  const loud = (from: number, seconds: number) => { const raw = ff('-ss', String(from), '-t', String(seconds), '-i', file, '-vn', '-ac', '1', '-f', 's16le', '-') as Buffer; let m = 0; for (let k = 0; k < raw.length; k += 2) m = Math.max(m, Math.abs(raw.readInt16LE(k))); return m; };
  assert.ok(loud(1.9, 0.2) > 1.2 * loud(1, 0.2), 'обе ноты вместе громче одной');
  assert.ok(loud(5.08, 0.15) < 300, `тишина под стоп-кадром: ${loud(5.08, 0.15)}`);
});

test('титр, фигура, свой шрифт и субтитры на сервере, субтитры отключаются', { timeout: 280_000 }, async () => {
  const sequenceId = doc.sequenceOrder[0]!;
  const [V1, V2, V3] = doc.sequences[sequenceId]!.trackOrder as [string, string, string];
  let d = structuredClone(doc);
  d.sequences[sequenceId]!.items = {};
  let n = 0;
  const run = (c: Parameters<typeof execute>[1], a: object) => { d = execute(d, c, { sequenceId, ...a } as never, `g${n++}`); };
  run(placeClips, { at: 0, mode: 'overwrite', clips: [{ mediaRefId: 'a', sourceIn: 0, duration: 40 * F, trackId: V1, audio: false }] });
  // Свой шрифт пространства: файл лежит в хранилище, строка в базе.
  const fontId = uuid();
  const bytes = readFileSync(new URL('../../../../packages/storage/fonts/GolosText.ttf', import.meta.url));
  await storage.put(`${fontPrefix(workspace, fontId)}font`, bytes, 'font/ttf');
  await db.query(`INSERT INTO fonts (id, workspace_id, name, style, size, cyrillic, kyrgyz, axes) VALUES ($1, $2, 'x', '', $3, true, true, '{}')`, [fontId, workspace, bytes.length]);
  const red = solid('#ff0000');
  run(addGraphic, { trackId: V2, at: 0, duration: 40 * F, text: { ...defaultText('ШШШ'), style: defaultStyle({ font: `u:${fontId}`, size: 40, weight: 900, fill: red }) }, graphic: defaultGraphic({ anim: { in: { ...presetAnim('typewriter'), duration: 30 * F } } }), y: 0.3 });
  run(addGraphic, { trackId: V3, at: 20 * F, duration: 20 * F, shape: { ...defaultShape('rectangle'), width: 10, height: 10, fill: solid('#0000ff') }, graphic: defaultGraphic(), x: 0.05, y: 0.05 });
  run(addCaptionTrack, { language: 'ky', name: 'KY', cues: [{ start: 10 * F, end: 30 * F, text: 'Өмүр' }] });
  const [W, H] = [480, 270];
  const shots = async (more: object) => {
    const r = await finished(await submit({ format: 'h264', height: H, width: W, ...more }, 0, 40, d));
    assert.equal(r.status, 'done', lines.join('\n'));
    const raw = ff('-i', await download(r.storage_key, `${uuid()}.mp4`), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-') as Buffer;
    assert.equal(raw.length, 40 * W * H * 3);
    return (f: number, hit: (r: number, g: number, b: number) => boolean, y0 = 0, y1 = H) => { let c = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { const i = (f * H * W + y * W + x) * 3; if (hit(raw[i]!, raw[i + 1]!, raw[i + 2]!)) c++; } return c; };
  };
  const isRed = (r: number, g: number, b: number) => r > 200 && g < 60 && b < 60;
  const isBlue = (r: number, g: number, b: number) => b > 200 && r < 60 && g < 60;
  const white = (r: number, g: number, b: number) => r > 235 && g > 235 && b > 235;
  const burned = await shots({});
  // Буквы появляются по одной: к концу их втрое больше, чем было вначале.
  const ink = [0, 8, 18, 35].map((f) => burned(f, isRed));
  assert.ok(ink[0]! < 50 && ink[1]! > 1000 && ink[2]! > ink[1]! * 1.7 && ink[3]! > ink[2]! * 1.3, ink.join());
  assert.deepEqual([burned(19, isBlue) > 0, burned(21, isBlue) > 500], [false, true]);
  assert.deepEqual([5, 12, 28, 32].map((f) => burned(f, white, H * 0.8) > 60), [false, true, true, false]);
  const clean = await shots({ captions: false });
  assert.equal(clean(12, white, Math.round(H * 0.8)), 0);
  assert.ok(Math.abs(clean(35, isRed) - ink[3]!) < ink[3]! * 0.05);
});

test('кадры для помощника: свои моменты, прокси вместо оригинала, чужая просьба не мешает', async () => {
  const frames = new Queue(FRAMES_QUEUE, { connection: { url: REDIS_URL } });
  await frames.obliterate({ force: true });
  const [thread, run, task] = [uuid(), uuid(), uuid()];
  await db.query(`INSERT INTO ai_threads (id, project_id, created_by, title) VALUES ($1, $2, $3, 'x')`, [thread, project, user]);
  await db.query(`INSERT INTO ai_runs (id, thread_id, project_id, workspace_id, created_by, mode, quality, recipe, brief, status, base_version, credits_price) VALUES ($1, $2, $3, $4, $5, 'assist', 'fast', 'RC-00', '{}', 'waiting', 1, 3)`, [run, thread, project, workspace, user]);
  const base = createProjectDoc({ sequenceName: 's', preset: 'youtube1080', frameRate: '30' });
  const [sequenceId] = base.sequenceOrder;
  const track = Object.values(base.sequences[sequenceId!]!.tracks).find((t) => t.name === 'V1')!.id;
  let d = execute(base, addMedia, { ...doc.mediaRefs.a!, id: 'a' }, 'a');
  d = execute(d, placeClips, { sequenceId: sequenceId!, at: 0, mode: 'overwrite', clips: [{ trackId: track, mediaRefId: 'a', sourceIn: 0, duration: 60 * F, audio: false }] }, 'b');
  // Последний момент за концом ролика: берём последний кадр.
  await db.query('INSERT INTO ai_frames (id, run_id, sequence_id, document, ticks) VALUES ($1, $2, $3, $4, $5)', [task, run, sequenceId, JSON.stringify(d), JSON.stringify([3 * F, 11 * F, 900 * F])]);
  if (worker.worker.closing) boot();
  await frames.add('x', { taskId: task });
  let row: { status: string; keys: string[]; document: unknown } | undefined;
  for (let n = 0; n < 600 && row?.status !== 'done'; n++) { await new Promise((r) => setTimeout(r, 100)); row = (await db.query('SELECT status, keys, document FROM ai_frames WHERE id = $1', [task])).rows[0]; assert.notEqual(row?.status, 'failed', lines.join('\n')); }
  await frames.close();
  assert.equal(row!.document, null);
  for (const [n, frame] of [3, 11, 59].entries()) {
    const file = path.join(dir, `still-${n}.jpg`);
    writeFileSync(file, (await storage.bytes(row!.keys[n]!))!);
    const raw = ff('-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-');
    assert.equal(raw.length, 640 * 360);
    const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
    const want = ((luma(frame) - 16) * 255) / 219;
    assert.ok(Math.abs(mean - want) < 5, `кадр ${frame}: ${mean} вместо ${want}`);
  }
});
