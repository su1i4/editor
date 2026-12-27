import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInvariants, createProjectDoc, defaultGraphic, defaultText, projectDocSchema, VIDEO_TRANSITIONS } from '@editor/schema';
import * as t from '../dist/index.js';

const F = 9600;
const valid = (d) => { projectDocSchema.parse(d); assert.deepEqual(checkInvariants(d), []); };
/** Секвенция, в которой есть всё, что ссылается друг на друга. */
function rich(name = 's') {
  let doc = createProjectDoc({ sequenceName: name, preset: 'youtube1080', frameRate: '25' });
  const sequenceId = doc.sequenceOrder[0];
  let n = 0;
  const run = (c, a, raw = false) => { doc = t.execute(doc, c, raw ? a : { sequenceId, ...a }, `${name}${n++}`); };
  run(t.addMedia, { id: 'v', assetId: 'asset-v', name: 'v', kind: 'video', hasAudio: true, duration: 1000 * F, interpretation: {} }, true);
  run(t.addMedia, { id: 'vm', assetId: 'asset-vm', name: 'vm', kind: 'video', duration: 1000 * F, matteOf: 'v', interpretation: {} }, true);
  const seq = () => doc.sequences[sequenceId];
  const [V1, V2, , A1, A2] = seq().trackOrder;
  for (const at of [0, 50]) run(t.placeClips, { at: at * F, mode: 'overwrite', clips: [{ trackId: V1, mediaRefId: 'v', sourceIn: (100 + at * 4) * F, duration: 50 * F, audio: false }, { trackId: A1, mediaRefId: 'v', sourceIn: (100 + at * 4) * F, duration: 50 * F, audio: true }] });
  const clips = () => Object.values(seq().items).filter((i) => i.trackId === V1).sort((a, b) => a.start - b.start);
  run(t.addEffect, { ids: [clips()[0].id], type: 'gaussian' });
  run(t.addMask, { itemId: clips()[0].id, effectId: clips()[0].effects[0].id, kind: 'ellipse' });
  run(t.addGrade, { itemId: clips()[0].id, name: 'b', first: 'a' });
  run(t.addTransition, { cuts: [{ trackId: V1, fromItemId: clips()[0].id, toItemId: clips()[1].id }], type: VIDEO_TRANSITIONS[0], duration: 10 * F, align: 'center', missing: 'repeat' });
  run(t.addGraphic, { trackId: V2, at: 0, duration: 25 * F, text: defaultText(V1), graphic: defaultGraphic({}) });
  run(t.setMatte, { itemId: clips()[1].id, matte: { trackId: V2, by: 'alpha', inverted: false } });
  run(t.setStabilize, { itemId: clips()[1].id, stabilize: { analysis: 'st', mode: 'smooth', strength: 0.5, crop: 0.2, edges: 'zoom', rolling: 0 }, analysis: { id: 'st', mediaRefId: 'v', from: 0, step: 0.04, aspect: 1.78, data: [] } });
  run(t.addBus, { name: 'Зал' });
  const bus = Object.keys(seq().buses)[0];
  run(t.setRoute, { strip: A1, out: bus });
  run(t.setSend, { strip: A2, to: bus, gain: 0.5 });
  run(t.addCaptionTrack, { language: 'ky', name: 'KY', cues: [{ start: 0, end: 20 * F, text: 'Салам' }] });
  run(t.putMarker, { marker: { id: 'm1', at: 5 * F, duration: 0, name: 'м', color: 'amber', kind: 'note', note: '' } });
  valid(doc);
  return { doc, sequenceId, V1 };
}
/** Все id внутри секвенции. */
const inside = (s) => [...Object.keys(s.tracks), ...Object.keys(s.items), ...Object.keys(s.transitions), ...Object.keys(s.markers), ...Object.keys(s.buses ?? {}), ...Object.values(s.items).flatMap((i) => [...i.effects.map((e) => e.id), ...i.masks.map((m) => m.id), ...(i.grades?.list.map((g) => g.id) ?? [])])];
/** Секвенция без id: копия обязана совпасть с исходной. */
const bare = (s) => {
  const ids = [...new Set([...inside(s), ...Object.values(s.items).flatMap((i) => i.linkId ?? [])])];
  const title = Object.values(s.items).find((i) => i.text);
  const text = JSON.stringify({ ...s, id: '', name: '', items: { ...s.items, [title.id]: { ...title, text: { ...title.text, content: 'слово' } } } });
  return ids.reduce((t, id, n) => t.replaceAll(`"${id}"`, `"#${n}"`), text);
};

test('копия секвенции: содержимое то же, id новые, правка копии не трогает оригинал', () => {
  const { doc, sequenceId, V1 } = rich();
  const made = t.execute(doc, t.insertSequence, { id: 'copy', name: 'Копия', after: sequenceId, ...t.packSequence(doc, sequenceId) }, 'z');
  valid(made);
  assert.deepEqual(made.sequenceOrder, [sequenceId, 'copy']);
  const [a, b] = [made.sequences[sequenceId], made.sequences.copy];
  const old = new Set(inside(a));
  assert.deepEqual(inside(b).filter((x) => old.has(x)), []);
  assert.equal(Object.values(b.items).find((i) => i.text).text.content, V1, 'слово, похожее на id, осталось словом');
  assert.deepEqual(JSON.parse(bare(b)), JSON.parse(bare(a)));
  assert.deepEqual(Object.keys(made.mediaRefs), Object.keys(doc.mediaRefs));
  assert.deepEqual(t.execute(doc, t.insertSequence, { id: 'copy', name: 'Копия', after: sequenceId, ...t.packSequence(doc, sequenceId) }, 'z'), made, 'повтор даёт то же самое');
  // Отмена убирает всё одним шагом.
  assert.deepEqual(t.apply(made, t.invert(t.diff(doc, made))), doc);
});

test('вставка в другой проект: файлы приезжают, знакомый файл не двоится', () => {
  const { doc, sequenceId } = rich('src');
  const pack = JSON.parse(JSON.stringify(t.packSequence(doc, sequenceId)));
  const empty = createProjectDoc({ sequenceName: 'другой', preset: 'vertical', frameRate: '30' });
  const a = t.execute(empty, t.insertSequence, { id: 'x', name: 'x', ...pack }, 'p');
  valid(a);
  assert.deepEqual(Object.values(a.mediaRefs).map((r) => r.assetId).sort(), ['asset-v', 'asset-vm']);
  assert.ok(Object.values(a.mediaRefs).find((r) => r.matteOf), 'силуэт приехал вместе с файлом');
  assert.equal(Object.keys(a.analyses).length, 1);
  // Там уже есть этот файл под другим именем, а под прежним id лежит чужой.
  let other = t.execute(empty, t.addMedia, { id: 'mine', assetId: 'asset-v', name: 'mine', kind: 'video', hasAudio: true, duration: 1000 * F, interpretation: {} });
  other = t.execute(other, t.addMedia, { id: 'v', assetId: 'чужой', name: 'чужой', kind: 'video', duration: 20 * F, interpretation: {} });
  const b = t.execute(other, t.insertSequence, { id: 'x', name: 'x', ...pack }, 'p');
  valid(b);
  assert.ok(Object.values(b.sequences.x.items).filter((i) => i.mediaRefId).every((i) => i.mediaRefId === 'mine'));
  assert.equal(Object.values(b.mediaRefs).filter((r) => r.assetId === 'asset-v').length, 1);
  assert.throws(() => t.execute(empty, t.insertSequence, { id: 'x', name: 'x', sequence: pack.sequence }), { reason: 'NOT_FOUND' });
  assert.throws(() => t.execute(b, t.insertSequence, { id: 'x', name: 'x', ...pack }), { reason: 'BLOCKED' });
});

test('у каждой команды и каждого аргумента есть описание', () => {
  const lost = [];
  for (const c of t.COMMANDS.values()) {
    if (c.describe.length < 10) lost.push(c.id);
    for (const { path, field } of t.fieldsOf(c.id, t.schemaOf(c))) if (!field.description) lost.push(`${c.id}: ${path}`);
  }
  assert.deepEqual(lost, []);
  assert.ok(t.COMMANDS.size >= 108);
});
