import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Message, ModelRequest } from '@editor/agent';
import { Models, priceOf, ProviderDown } from '../src/models.js';
// @ts-expect-error: заглушка поставщиков, обычный JavaScript
import { startStub as open } from '../../test/stub.mjs';

// Упавшая проверка не должна оставить сервер открытым: тест тогда не кончится.
const startStub = async () => { const s = await open(); after(() => s.close()); return s; };
const ask = (messages: Message[], role: 'small' | 'main' = 'main'): ModelRequest => ({ role, system: 'Правила', messages, tools: [{ name: 'edit', description: 'Правка', schema: { type: 'object', properties: { x: { type: 'number' } } } }] });
const hello: Message = { role: 'user', content: [{ type: 'text', text: 'материал', cache: true }, { type: 'text', text: 'просьба' }] };

test('оба поставщика: вызов, ответ с картинкой, подпись размышлений, кэш и цена', async () => {
  const stub = await startStub();
  const m = new Models({ env: stub.env, log: () => {} });
  assert.deepEqual(m.can(), ['main', 'small', 'vision', 'vendor:Anthropic', 'vendor:OpenAI']);
  for (const [role, vendor, model, cost] of [['main', 'anthropic', 'claude-sonnet-5-6', (5000 * 2 + 15000 * 0.1 + 300 * 10) / 1e6], ['small', 'openai', 'gpt-6-luna', (5000 * 0.1 + 15000 * 0.01 + 300 * 0.5) / 1e6]] as const) {
    stub.script({ text: 'Думаю', calls: [{ name: 'edit', args: { x: 1 } }] }, { text: 'Готово' });
    const one = await m.think(ask([hello], role));
    assert.deepEqual([one.text, one.calls.map((c) => [c.name, c.args]), one.model], ['Думаю', [['edit', { x: 1 }]], model]);
    assert.ok(Math.abs(one.cost - cost) < 1e-9, `${one.cost}`);
    const call = one.calls[0]!;
    const saved = JSON.parse(JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: one.text }, { type: 'call', call }], extra: one.extra })) as Message;
    const two = await m.think(ask([hello, saved, { role: 'user', content: [{ type: 'result', id: call.id, name: 'edit', text: 'сделано', images: [{ mime: 'image/jpeg', data: Buffer.from('кадр').toString('base64') }] }] }], role));
    assert.equal(two.text, 'Готово');
    const [a, b] = stub.log.slice(-2);
    assert.equal(a.vendor, vendor);
    assert.deepEqual([b.results, b.images], [['сделано'], 1], 'результат и картинка дошли');
    const text = JSON.stringify(b.body);
    // Без подписи поставщик откажется продолжать разговор с инструментами.
    assert.match(text, vendor === 'anthropic' ? /"signature":"sig-/ : /"encrypted_content":"enc-/);
    if (vendor === 'anthropic') assert.ok((text.match(/cache_control/g) ?? []).length >= 3 && (text.match(/cache_control/g) ?? []).length <= 4, 'не больше четырёх меток кэша');
    else assert.equal(b.body.store, false, 'поставщик разговор не хранит');
  }
  stub.close();
});

test('основной поставщик лежит: три попытки, потом запасной; история переезжает без чужих подписей', async () => {
  const stub = await startStub();
  const m = new Models({ env: stub.env, log: () => {}, waits: [1, 1] });
  stub.script({ calls: [{ name: 'edit', args: {} }] }, { status: 529 }, { status: 500 }, { status: 529 }, { text: 'Я запасной' });
  const one = await m.think(ask([hello]));
  const history: Message[] = [hello, { role: 'assistant', content: [{ type: 'call', call: one.calls[0]! }], extra: one.extra }, { role: 'user', content: [{ type: 'result', id: one.calls[0]!.id, name: 'edit', text: 'нет', error: true }] }];
  const two = await m.think(ask(history));
  assert.deepEqual([two.text, two.model], ['Я запасной', 'gpt-6.2-sol']);
  assert.deepEqual(stub.log.map((x: { vendor: string }) => x.vendor), ['anthropic', 'anthropic', 'anthropic', 'anthropic', 'openai']);
  assert.doesNotMatch(JSON.stringify(stub.log.at(-1).body), /sig-/);
  stub.script(...Array(6).fill({ status: 503 }));
  await assert.rejects(m.think(ask([hello])), (e) => e instanceof ProviderDown && !e.off);
  stub.script({ status: 401 }, { status: 401 });
  await assert.rejects(m.think(ask([hello])), (e) => e instanceof ProviderDown && e.off, 'ключ не подходит: повторять незачем');
  assert.equal(stub.left(), 0);
  stub.close();
});

test('остановка обрывает запрос сразу, модель без цены не запускается', async () => {
  const stub = await startStub();
  const m = new Models({ env: stub.env, log: () => {} });
  stub.script({ wait: 5000, text: 'поздно' });
  const stop = new AbortController();
  const t = Date.now();
  setTimeout(() => stop.abort(), 100);
  await assert.rejects(m.think({ ...ask([hello]), signal: stop.signal }), (e: Error) => e.name === 'AbortError');
  assert.ok(Date.now() - t < 1000);
  assert.throws(() => new Models({ env: { ...stub.env, AI_MODEL_MAIN: 'openai:gpt-9' }, log: () => {} }), /не знаю/);
  assert.equal(priceOf('claude-haiku-5-5', { input: 200_000, cached: 0, written: 0, output: 0 }), 0.1, 'длинный запрос Haiku в пять раз дороже');
  assert.deepEqual(new Models({ env: {}, log: () => {} }).can(), []);
  stub.close();
});

test('один бесплатный ключ Gemini: все роли, подпись размышлений, исчерпанная модель уступает следующей', async () => {
  const stub = await startStub();
  const m = new Models({ env: { GEMINI_API_KEY: 'test-g', GEMINI_BASE_URL: `${stub.url}/v1beta` }, log: () => {}, waits: [1] });
  assert.deepEqual(m.can(), ['main', 'small', 'vision', 'vendor:Google']);
  stub.script({ status: 429 }, { status: 429 }, { text: 'Думаю', calls: [{ name: 'edit', args: { x: 1 } }] }, { text: 'Готово' });
  const one = await m.think(ask([hello]));
  assert.deepEqual([one.model, one.text, one.calls.map((c) => [c.name, c.args])], ['gemini-3.5-flash-lite', 'Думаю', [['edit', { x: 1 }]]]);
  assert.ok(Math.abs(one.cost - (5000 * 0.3 + 15000 * 0.03 + 300 * 2.5) / 1e6) < 1e-9);
  const call = one.calls[0]!;
  const saved = JSON.parse(JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: one.text }, { type: 'call', call }], extra: one.extra })) as Message;
  const two = await m.think(ask([hello, saved, { role: 'user', content: [{ type: 'result', id: call.id, name: 'edit', text: 'сделано', images: [{ mime: 'image/jpeg', data: Buffer.from('кадр').toString('base64') }] }] }], 'small'));
  assert.equal(two.text, 'Готово');
  const b = stub.log.at(-1);
  assert.match(JSON.stringify(b.body), /"thoughtSignature":"sig-/);
  assert.match(JSON.stringify(b.results), /сделано/);
  assert.equal(b.images, 1);
  const seen = await (stub.script({ text: '{"n":1}' }), m.see({ system: 'x', parts: [{ text: 'y' }, { image: Buffer.from('a'), mime: 'image/jpeg' }], schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] } }));
  assert.deepEqual(seen.data, { n: 1 });
  stub.close();
});
