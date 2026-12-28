import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInvariants, createProjectDoc } from '@editor/schema';
import * as t from '../dist/index.js';

const S = 240_000;
function project() {
  let doc = createProjectDoc({ sequenceName: 's', preset: 'youtube1080', frameRate: '25' });
  const id = doc.sequenceOrder[0];
  let n = 0;
  const run = (c, a) => { doc = t.execute(doc, c, { sequenceId: id, ...a }, `s${n++}`); assert.deepEqual(checkInvariants(doc), []); };
  const by = (name) => Object.values(doc.sequences[id].tracks).find((x) => x.name === name).id;
  doc = t.execute(doc, t.addMedia, { id: 'm', assetId: 'x', name: 'm', kind: 'video', hasAudio: true, duration: 20 * S, interpretation: {} });
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('V1'), mediaRefId: 'm', sourceIn: 2 * S, duration: 10 * S, audio: false }, { trackId: by('A1'), mediaRefId: 'm', sourceIn: 2 * S, duration: 10 * S, audio: true }] });
  const lane = (name) => Object.values(doc.sequences[id].items).filter((i) => i.trackId === by(name)).sort((a, b) => a.start - b.start);
  return { run, by, lane, seq: () => doc.sequences[id] };
}
const xAt = (i, at) => { const k = i.motion.x.keys; if (!k) return i.motion.x.value; const n = k.findLastIndex((p) => p.t <= at); if (n < 0) return k[0].v; const [a, b] = [k[n], k[n + 1]]; return !b || a.interp === 'hold' ? a.v : a.v + ((b.v - a.v) * (at - a.t)) / (b.t - a.t); };

test('кадр 9:16 идёт за лицом, не выходит за край, на склейке прыгает, а не едет', () => {
  const p = project();
  // До 6-й секунды файла человек идёт слева направо, потом другой план и лицо справа с дрожью.
  const shots = [
    { from: 0, to: 6 * S, points: Array.from({ length: 19 }, (_, n) => ({ t: (n * S) / 3, x: 0.2 + n * 0.02, y: 0.4 })) },
    { from: 6 * S, to: 20 * S, points: Array.from({ length: 40 }, (_, n) => ({ t: 6 * S + (n * S) / 3, x: 0.9 + (n % 2) * 0.01, y: 0.4 })) },
  ];
  const subjects = t.subjectsFor(p.seq(), 9 / 16, () => ({ aspect: 16 / 9, shots }));
  p.run(t.reframe, { width: 1080, height: 1920, subjects });
  const [i] = p.lane('V1');
  assert.deepEqual([p.seq().width, p.seq().height, i.motion.fit], [1080, 1920, 'fill']);
  const w = (16 / 9) / (9 / 16);
  const seen = (at) => 0.5 - (xAt(i, at) - 0.5) / w; // середина видимого куска в долях картинки
  for (let s = 0; s < 4; s += 0.25) { const real = 0.2 + (s + 2) * 3 * 0.02; assert.ok(Math.abs(seen(s * S) - real) < (9 / 16) / (16 / 9) / 2 - 0.03, `лицо в кадре на ${s} с: ${seen(s * S)} ${real}`); }
  assert.ok(Math.abs(seen(4.5 * S) - (1 - 0.316 / 2)) < 0.01, 'у края кадр упирается в край');
  assert.ok(i.motion.x.keys.some((k) => k.interp === 'hold' && k.t < 4 * S + 1), 'между планами скачок');
  assert.ok(i.motion.x.keys.length < 30, `ключей ${i.motion.x.keys.length}: их ещё править руками`);
  const [x, k] = [i.motion.x.keys, S / 8];
  for (let n = 0; n < 4 * S - k; n += k) assert.ok(Math.abs(xAt(i, n + k) - xAt(i, n)) / w <= 0.4 / 8 + 0.004, 'без рывков');
  const pace = Array.from({ length: 8 }, (_, n) => (seen((1 + n * 0.25 + 0.25) * S) - seen((1 + n * 0.25) * S)) * 4);
  assert.ok(Math.max(...pace) - Math.min(...pace) < 0.02, `человек идёт ровно, и кадр идёт ровно: ${pace.map((v) => v.toFixed(3))}`);
  assert.ok(x.every((q) => q.v <= w / 2 + 1e-9 && q.v >= 1 - w / 2 - 1e-9));
});

test('нет лиц: середина. Клип в углу кадра не трогаем', () => {
  const p = project();
  p.run(t.setLook, { ids: [p.lane('V1')[0].id], scale: 0.3 });
  const subjects = t.subjectsFor(p.seq(), 1, () => ({ aspect: 16 / 9, shots: [{ from: 0, to: 20 * S, points: [] }] }));
  p.run(t.reframe, { width: 1080, height: 1080, subjects });
  assert.equal(p.lane('V1')[0].motion.fit, 'fit');
  p.run(t.setLook, { ids: [p.lane('V1')[0].id], scale: 1 });
  p.run(t.reframe, { width: 1080, height: 1080, subjects });
  assert.deepEqual([p.lane('V1')[0].motion.fit, p.lane('V1')[0].motion.x], ['fill', { value: 0.5 }]);
});

test('склейки режут картинку вместе со звуком', () => {
  const p = project();
  p.run(t.splitAt, { ids: [p.lane('V1')[0].id, p.lane('A1')[0].id], at: [3 * S, S, 30 * S, 3 * S + 10] });
  assert.deepEqual(p.lane('V1').map((i) => [i.start / S, i.duration / S, i.sourceIn / S]), [[0, 1, 2], [1, 2, 3], [3, 7, 5]]);
  p.lane('V1').forEach((v, n) => assert.equal(v.linkId, p.lane('A1')[n].linkId));
  assert.equal(new Set(p.lane('V1').map((i) => i.linkId)).size, 3);
  assert.throws(() => p.run(t.splitAt, { ids: [p.lane('V1')[0].id], at: [50 * S] }), /NOTHING/);
});
