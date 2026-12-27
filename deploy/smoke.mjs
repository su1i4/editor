/**
 * Проходит путь человека на поднятом сервере: node deploy/smoke.mjs http://localhost:3100
 * Нужны ffmpeg, ffprobe и собранные packages/schema и packages/timeline.
 * На сервере остаётся один тестовый пользователь с проектом.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultExport, defaultGraphic, defaultStyle, defaultText } from '../packages/schema/dist/index.js';
import { addGraphic, addMedia, execute, placeClips } from '../packages/timeline/dist/index.js';

const base = (process.argv[2] ?? 'http://localhost:3100').replace(/\/$/, '');
const dir = mkdtempSync(path.join(tmpdir(), 'smoke-'));
const cookies = new Map();
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
async function call(method, url, body, want = [200, 201, 204]) {
  const r = await fetch(`${base}/api/v1${url}`, { method, headers: { origin: base, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); cookies.set(k, v.join('=')); }
  const text = await r.text();
  assert.ok(want.includes(r.status), `${method} ${url}: ${r.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}
async function until(what, seconds, f) {
  for (let i = 0; i < seconds; i++) { const r = await f(); if (r) return r; await new Promise((x) => setTimeout(x, 1000)); }
  throw new Error(`Не дождались: ${what}`);
}

for (const page of ['/', '/register', '/lab']) assert.equal((await fetch(base + page)).status, 200, page);
const html = await (await fetch(`${base}/register`)).text();
const script = /\/_next\/static\/[^"]+\.js/.exec(html)?.[0];
assert.ok(script, 'на странице нет скриптов');
assert.equal((await fetch(base + script)).status, 200, script);
// Модели и onnxruntime лежат рядом с сайтом: без них не работают лица и удаление фона.
for (const f of ['faces.onnx', 'person.onnx', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.mjs']) assert.equal((await fetch(`${base}/vision/${f}`, { method: 'HEAD' })).status, 200, f);
step('Сайт открывается');

await call('POST', '/auth/register', { email: `smoke-${randomUUID()}@example.com`, password: randomUUID(), name: 'Проверка' });
const [{ id: workspace }] = await call('GET', '/workspaces');
const project = await call('POST', `/workspaces/${workspace}/projects`, { name: 'Проверка сервера' });
step('Регистрация и проект');

const file = path.join(dir, 'in.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=6', '-c:v', 'libx264', '-b:v', '30M', '-minrate', '30M', '-maxrate', '30M', '-bufsize', '30M', '-x264-params', 'nal-hrd=cbr', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
const bytes = readFileSync(file);
const { upload } = await call('POST', `/workspaces/${workspace}/uploads`, { name: 'Ролик.mp4', size: bytes.length, fingerprint: createHash('sha256').update(bytes).update(randomUUID()).digest('hex') });
const count = Math.ceil(bytes.length / upload.partSize);
const one = `/workspaces/${workspace}/uploads/${upload.assetId}`;
for (const { part, url } of await call('POST', `${one}/parts`, { parts: Array.from({ length: count }, (_, i) => i + 1) })) {
  // Браузер сначала спрашивает разрешение у хранилища: без CORS сайт ничего не выгрузит.
  const allowed = await fetch(url, { method: 'OPTIONS', headers: { origin: base, 'access-control-request-method': 'PUT' } });
  assert.ok(allowed.ok && allowed.headers.get('access-control-allow-origin'), `CORS: ${allowed.status}`);
  const r = await fetch(url, { method: 'PUT', body: bytes.subarray((part - 1) * upload.partSize, part * upload.partSize) });
  assert.ok(r.ok, `часть ${part}: ${r.status} ${await r.text()}`);
}
await call('POST', `${one}/complete`);
step(`Файл выгружен: ${(bytes.length / 1e6).toFixed(0)} МБ, частей ${count}`);

let state = await call('GET', `/projects/${project.id}/document`);
const sequenceId = state.document.sequenceOrder[0];
const S = 240_000;
let doc = execute(state.document, addMedia, { id: 'm', assetId: upload.assetId, name: 'Ролик', kind: 'video', hasAudio: true, duration: 6 * S, interpretation: {} }, 'a');
const [V1, V2, , A1] = doc.sequences[sequenceId].trackOrder;
const clip = { mediaRefId: 'm', sourceIn: 0, duration: 3 * S };
doc = execute(doc, placeClips, { sequenceId, at: 0, mode: 'overwrite', clips: [{ ...clip, trackId: V1, audio: false }, { ...clip, trackId: A1, audio: true }] }, 'b');
doc = execute(doc, addGraphic, { sequenceId, trackId: V2, at: 0, duration: 3 * S, text: { ...defaultText('Өмүр сулуу'), style: defaultStyle({ size: 20 }) }, graphic: defaultGraphic() }, 'c');
await call('PUT', `/projects/${project.id}/document`, { baseVersion: state.version, saveId: randomUUID(), document: doc });
state = await call('GET', `/projects/${project.id}/document`);

const asset = await until('обработка файла', 180, async () => {
  const list = await call('GET', `/projects/${project.id}/assets`);
  const a = (Array.isArray(list) ? list : list.assets).find((x) => x.id === upload.assetId);
  assert.notEqual(a?.status, 'failed', JSON.stringify(a));
  return a?.status === 'ready' && a;
});
step(`Файл обработан: ${asset.meta.video.codec} ${asset.meta.video.width}×${asset.meta.video.height}`);
const urls = await call('GET', `/workspaces/${workspace}/assets/${upload.assetId}/urls`);
assert.ok((await fetch(urls.proxy, { headers: { range: 'bytes=0-99' } })).ok, 'прокси не скачивается');

const id = randomUUID();
await call('POST', `/projects/${project.id}/exports`, { id, runner: 'server', name: 'Проверка', version: state.version, sequenceId, from: 0, to: 3 * S, settings: defaultExport({ format: 'h264', width: 640, height: 360 }) });
const t0 = Date.now();
await until('экспорт на сервере', 600, async () => {
  const list = await call('GET', `/projects/${project.id}/exports`);
  const e = (Array.isArray(list) ? list : list.exports).find((x) => x.id === id);
  assert.notEqual(e?.status, 'failed', JSON.stringify(e));
  return e?.status === 'done';
});
const { url } = await call('GET', `/projects/${project.id}/exports/${id}/url`);
const out = path.join(dir, 'out.mp4');
writeFileSync(out, Buffer.from(await (await fetch(url)).arrayBuffer()));
const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json', out])).streams;
assert.deepEqual(streams.map((s) => s.codec_name), ['h264', 'aac']);
assert.deepEqual([streams[0].width, streams[0].height, Number(streams[0].nb_read_frames)], [640, 360, 90]);
// Титр белый и крупный: если шрифт не доехал до контейнера, белого почти не будет.
const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1.5', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 24 });
const white = raw.reduce((n, v) => n + (v > 245 ? 1 : 0), 0) / raw.length;
assert.ok(white > 0.02, `титра не видно: белого ${(white * 100).toFixed(1)}%`);
step(`Готовый ролик: 90 кадров, звук, титр на месте. Экспорт занял ${((Date.now() - t0) / 1000).toFixed(0)} с`);
