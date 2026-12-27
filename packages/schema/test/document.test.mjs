import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  can, checkInvariants, createProjectDoc, DocumentTooNewError, FRAME_RATE_KEYS, FRAME_RATES,
  frameDuration, loadDocument, PRESET_KEYS, projectDocSchema, summarize,
} from '../dist/index.js';

const doc = () => createProjectDoc({ sequenceName: 'Главная', preset: 'youtube1080', frameRate: '30' });
const seqOf = (d) => d.sequences[d.sequenceOrder[0]];
const codes = (d) => checkInvariants(projectDocSchema.parse(d)).map((v) => v.code);
const v = (value) => ({ value });
let n = 0;
const item = (trackId, start, duration, extra = {}) => ({
  id: `i${n++}`, trackId, kind: 'adjustment', start, duration, sourceIn: 0, enabled: true,
  time: { curve: v(1), reverse: false, interpolation: 'nearest' },
  motion: {
    x: v(0.5), y: v(0.5), scaleX: v(1), scaleY: v(1), rotation: v(0), anchorX: v(0.5), anchorY: v(0.5),
    crop: { left: v(0), right: v(0), top: v(0), bottom: v(0), feather: v(0) }, fit: 'fit',
  },
  opacity: v(1), blend: 'normal', effects: [], masks: [], ...extra,
});
const put = (seq, ...items) => items.forEach((i) => (seq.items[i.id] = i));

test('кадр любой частоты равен целому числу тиков из ТЗ', () => {
  for (const k of FRAME_RATE_KEYS) assert.ok(Number.isInteger(frameDuration(FRAME_RATES[k])), k);
  assert.equal(frameDuration(FRAME_RATES['23.976']), 10_010);
  assert.equal(frameDuration(FRAME_RATES['29.97']), 8_008);
  assert.equal(frameDuration(FRAME_RATES['59.94']), 4_004);
});

test('новый проект верен для каждого пресета и частоты', () => {
  for (const preset of PRESET_KEYS) {
    for (const frameRate of FRAME_RATE_KEYS) {
      const d = createProjectDoc({ sequenceName: 'x', preset, frameRate });
      assert.deepEqual(codes(d), []);
      assert.deepEqual(loadDocument(JSON.parse(JSON.stringify(d))), d);
    }
  }
});

test('клипы встык верны, наложение ловится, в том числе через клип', () => {
  const d = doc(); const s = seqOf(d); const t = s.trackOrder[0];
  put(s, item(t, 0, 80_000), item(t, 80_000, 80_000));
  assert.deepEqual(codes(d), []);
  assert.equal(summarize(d).seconds, 160_000 / 240_000);

  const e = doc(); const q = seqOf(e); const u = q.trackOrder[0];
  put(q, item(u, 0, 800_000), item(u, 8_000, 8_000), item(u, 400_000, 8_000));
  assert.deepEqual(codes(e), ['OVERLAP', 'OVERLAP']);
});

test('клипы не накладываются, переход стоит на склейке внутри своих клипов', () => {
  const d = doc(); const s = seqOf(d); const t = s.trackOrder[0];
  const a = item(t, 0, 80_000); const b = item(t, 80_000, 80_000);
  put(s, a, b);
  s.transitions.x = { id: 'x', type: 'cross', trackId: t, fromItemId: a.id, toItemId: b.id, start: 64_000, duration: 32_000, params: {} };
  assert.deepEqual(codes(d), []);
  s.transitions.x.duration = 8_000;
  assert.deepEqual(codes(d), ['LOST_TRANSITION'], 'склейка вне перехода');
  delete s.transitions.x;
  b.start = 64_000;
  assert.deepEqual(codes(d), ['OVERLAP']);
});

test('граница кадра, длина, начало и выход за исходник', () => {
  const d = doc(); const s = seqOf(d); const [t1, t2, t3, a1] = s.trackOrder;
  d.mediaRefs.m = { id: 'm', assetId: 'a', name: 'a.mp4', duration: 80_000, interpretation: {} };
  put(s, item(t1, 100, 8_000), item(t2, 0, 0), item(t3, -8_000, 8_000));
  assert.deepEqual(codes(d).sort(), ['EMPTY_DURATION', 'NEGATIVE_START', 'OFF_FRAME']);
  s.items = {};
  put(s, item(a1, 5, 80_000, { kind: 'media', mediaRefId: 'm' }));
  assert.deepEqual(codes(d), [], 'звук может стоять на сэмпле, а не на кадре');
  Object.values(s.items)[0].time.curve.value = 2;
  assert.deepEqual(codes(d), ['OUT_OF_SOURCE']);
});

test('цикл вложенных секвенций и висячие ссылки', () => {
  const d = doc(); const a = seqOf(d);
  const other = createProjectDoc({ sequenceName: 'B', preset: 'square', frameRate: '25' }); const b = seqOf(other);
  d.sequences[b.id] = b; d.sequenceOrder.push(b.id);
  put(a, item(a.trackOrder[0], 0, 8_000, { kind: 'sequence', sequenceId: b.id }));
  assert.deepEqual(codes(d), []);
  put(b, item(b.trackOrder[0], 0, 9_600, { kind: 'sequence', sequenceId: a.id }));
  assert.deepEqual(codes(d), ['CYCLE']);
  b.items = {};
  put(b, item('constructor', 0, 9_600), item(b.trackOrder[0], 0, 9_600, { kind: 'media' }));
  assert.deepEqual(codes(d), ['MISSING_REF', 'MISSING_REF']);
});

test('незнакомый эффект сохраняется без потерь', () => {
  const d = doc(); const s = seqOf(d);
  const fx = { id: 'e', type: 'vendor.future', version: 9, enabled: true, params: { a: { value: { deep: [1, 'x'] } } }, maskIds: [], seed: 4 };
  put(s, item(s.trackOrder[0], 0, 8_000, { effects: [fx] }));
  assert.deepEqual(Object.values(seqOf(loadDocument(d)).items)[0].effects[0], fx);
});

test('миграции идут по шагам, слишком новый документ отклоняется', () => {
  const old = { ...doc(), schemaVersion: -1 };
  const calls = [];
  const steps = {
    [-1]: (x) => (calls.push(-1), { ...x, schemaVersion: 0 }),
    0: (x) => (calls.push(0), { ...x, schemaVersion: 1 }),
  };
  assert.equal(loadDocument(old, steps).schemaVersion, 1);
  assert.deepEqual(calls, [-1, 0]);
  assert.throws(() => loadDocument({ ...doc(), schemaVersion: 2 }), DocumentTooNewError);
  assert.throws(() => loadDocument({ ...doc(), schemaVersion: 0 }), /Нет миграции/);
});

test('роли', () => {
  assert.ok(can('editor', 'edit') && !can('editor', 'manage') && !can('commenter', 'edit') && can('owner', 'own') && !can('admin', 'own'));
});
