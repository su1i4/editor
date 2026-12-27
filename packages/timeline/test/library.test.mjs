import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInvariants, createProjectDoc, loadDocument } from '@editor/schema';
import * as t from '../dist/index.js';

const doc = () => createProjectDoc({ sequenceName: 'x', preset: 'square', frameRate: '25' });
const ref = (id, extra) => ({ id, assetId: `a-${id}`, name: `${id}.mp4`, interpretation: {}, ...extra });
const valid = (d) => assert.deepEqual(checkInvariants(loadDocument(JSON.parse(JSON.stringify(d)))), []);

test('папки и файлы: исходный документ не меняется, удаление папки ничего не теряет', () => {
  const start = doc();
  const copy = structuredClone(start);
  let d = t.execute(start, t.createBin, { id: 'a', name: 'Съёмка', parentId: null });
  d = t.execute(d, t.createBin, { id: 'b', name: 'День 1', parentId: 'a' });
  d = t.execute(d, t.addMedia, ref('m', { binId: 'b' }));
  d = t.execute(d, t.addMedia, ref('n', { binId: 'нет такой' }));
  assert.equal(d.mediaRefs.n.binId, undefined);
  assert.throws(() => t.execute(d, t.moveBin, { id: 'a', parentId: 'b' }), { reason: 'CYCLE' });
  assert.throws(() => t.execute(d, t.moveBin, { id: 'a', parentId: 'a' }), { reason: 'CYCLE' });
  valid(d);
  d = t.execute(d, t.removeBin, { id: 'b' });
  assert.equal(d.mediaRefs.m.binId, 'a');
  d = t.execute(d, t.removeBin, { id: 'a' });
  assert.equal(d.mediaRefs.m.binId, undefined);
  valid(d);
  assert.deepEqual(start, copy);
});

test('используемый файл не удалить, замена сохраняет место', () => {
  let d = t.execute(doc(), t.addMedia, ref('m', { duration: 9600, kind: 'video' }));
  const seq = Object.values(d.sequences)[0];
  seq.items.i = { mediaRefId: 'm', sourceIn: 0, duration: 0, time: { curve: { value: 1 } } };
  assert.throws(() => t.execute(d, t.removeMedia, { ids: ['m'] }), { reason: 'IN_USE' });
  d = t.execute(d, t.relinkMedia, { id: 'm', assetId: 'new', name: 'new.png', kind: 'image' });
  assert.deepEqual(d.mediaRefs.m, { id: 'm', assetId: 'new', name: 'new.png', kind: 'image', interpretation: {} });
  delete Object.values(d.sequences)[0].items.i;
  assert.deepEqual(t.execute(d, t.removeMedia, { ids: ['m', 'уже нет'] }).mediaRefs, {});
});
