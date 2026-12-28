import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Embedder, wordsQuery } from '../dist/index.js';

test('поиск по словам терпит окончания и мусор', () => {
  assert.equal(wordsQuery('Где свадьбой?'), 'где:* | свадь:*');
  assert.equal(wordsQuery("балдарга ' | & !"), 'балда:*');
  assert.equal(wordsQuery('... !!!'), '');
});
test('поиска по смыслу нет: ответ сразу, в Redis не ходим', async () => {
  const e = new Embedder('redis://127.0.0.1:1', async () => false);
  assert.equal(await e.query('цена'), null);
  await e.close();
});
