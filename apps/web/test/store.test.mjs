import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createProjectDoc } from '@editor/schema';
import { addTrack, putMarker, removeTrack, renameSequence } from '@editor/timeline';

/** Сборщик понимает '@/…' и импорты без расширения, а Node нет. */
const src = fileURLToPath(new URL('../src/', import.meta.url));
registerHooks({
  resolve(name, ctx, next) {
    const base = name.startsWith('@/') ? src + name.slice(2) : name.startsWith('.') && ctx.parentURL?.includes('/apps/web/src/') ? fileURLToPath(new URL(name, ctx.parentURL)) : null;
    const file = base && [`${base}.ts`, `${base}/index.ts`, base].find((f) => /\.\w+$/.test(f) && existsSync(f));
    return file ? next(pathToFileURL(file).href, ctx) : next(name, ctx);
  },
});

/** Сервер в памяти: хранит документ, отвечает как настоящий. */
function server(document) {
  const state = { version: 1, saveId: null, document, offline: false, puts: 0 };
  globalThis.fetch = async (url, o) => {
    if (state.offline) throw new TypeError('нет сети');
    if (o.method === 'PUT') {
      state.puts++;
      const b = JSON.parse(await o.body.text());
      if (b.baseVersion !== state.version) return Response.json({ code: 'VERSION_CONFLICT', message: '', requestId: '' }, { status: 409 });
      Object.assign(state, { version: state.version + 1, saveId: b.saveId, document: b.document });
      return Response.json({ version: state.version });
    }
    return Response.json({ version: state.version, saveId: state.saveId, document: state.document });
  };
  return state;
}
const { DocumentStore, op } = await import('../src/entities/document/store.ts');
const start = () => createProjectDoc({ sequenceName: 's', preset: 'square', frameRate: '25' });
const open = (state) => new DocumentStore('p', { version: state.version, saveId: null, document: state.document }, false);
const marker = (sequenceId, id, at = 0) => op(putMarker, { sequenceId, marker: { id, at, duration: 0, name: id, color: 'amber', kind: 'note', note: '' } });

test('пачка команд: один шаг отмены с подписью, один повтор возвращает всё', async () => {
  const state = server(start());
  const s = open(state);
  const [before, id] = [s.document, s.document.sequenceOrder[0]];
  await s.runBatch([marker(id, 'a'), marker(id, 'b', 9600), op(renameSequence, { id, name: 'новое' })], 'ИИ: три правки');
  assert.equal(Object.keys(s.document.sequences[id].markers).length, 2);
  assert.deepEqual(s.past.map((e) => e.label), ['ИИ: три правки']);
  assert.deepEqual(state.document, JSON.parse(JSON.stringify(s.document)));
  const after = s.document;
  s.undo();
  assert.deepEqual(s.document, before);
  s.redo();
  assert.deepEqual(s.document, after);
  await s.settled();
});

test('отказ в середине: документ, история и сервер не меняются', async () => {
  const state = server(start());
  const s = open(state);
  const [before, id] = [s.document, s.document.sequenceOrder[0]];
  assert.throws(() => s.runBatch([marker(id, 'a'), op(removeTrack, { sequenceId: id, trackId: 'нет' }), marker(id, 'b')], 'x'), { reason: 'NOT_FOUND' });
  assert.throws(() => s.runBatch([marker(id, 'a'), op(putMarker, { sequenceId: id })], 'x'), { name: 'ZodError' });
  assert.equal(s.document, before);
  assert.deepEqual([s.past.length, s.busy, state.puts], [0, false, 0]);
  await s.runBatch([], 'пусто');
  assert.equal(s.past.length, 0);
});

test('чужая правка пришла раньше: пачка повторяется целиком или отклоняется целиком', async () => {
  const state = server(start());
  const s = open(state);
  const id = s.document.sequenceOrder[0];
  const track = s.document.sequences[id].trackOrder.at(-1);
  const other = open(state);
  await other.run(renameSequence, { id, name: 'чужое' });
  await s.runBatch([marker(id, 'a'), op(addTrack, { sequenceId: id, kind: 'audio' })], 'x');
  assert.deepEqual([state.document.sequences[id].name, Object.keys(state.document.sequences[id].markers)], ['чужое', ['a']]);
  // Теперь чужой удалил дорожку, на которую рассчитывала вторая команда пачки: первая тоже не проходит.
  const third = open(state);
  await third.run(removeTrack, { sequenceId: id, trackId: track });
  const problems = [];
  s.onProblem = (e) => problems.push(e.reason);
  await assert.rejects(s.runBatch([marker(id, 'b'), op(removeTrack, { sequenceId: id, trackId: track })], 'x'), { reason: 'NOT_FOUND' });
  assert.deepEqual(problems, ['NOT_FOUND']);
  assert.deepEqual(Object.keys(s.document.sequences[id].markers), ['a']);
});
