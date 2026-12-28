/**
 * Вместо поставщиков моделей: отвечает в их форматах, взятых из документации Anthropic Messages, OpenAI Responses и Gemini generateContent (декабрь 2026).
 * Настоящий код поставщика (AI SDK) ходит сюда по HTTP, как ходил бы к ним. Это не живая модель: что она ответит, задано заранее.
 *   POST /script {replies: [{text?, calls?: [{name, args}], status?, wait?}]}   очередь ответов
 *   GET  /log                                                                    что пришло
 * Очередь пуста: отвечает brain, простые правила для проверки сайта целиком.
 */
import { createServer } from 'node:http';

const read = async (req) => { const b = []; for await (const c of req) b.push(c); return Buffer.concat(b).toString(); };
let n = 0;

/** Что просили и что уже сделано, из любого из двух форматов. */
function look(vendor, body) {
  const items = vendor === 'anthropic' ? body.messages : vendor === 'google' ? body.contents : body.input;
  const texts = [];
  const results = [];
  let images = 0;
  const walk = (x, inResult = false) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(y, inResult));
    if (!x || typeof x !== 'object') return;
    if (x.type === 'tool_result') { results.push(typeof x.content === 'string' ? x.content : (x.content ?? []).map((c) => c.text ?? '').filter(Boolean).join('\n')); walk(x.content, true); return; }
    if (x.functionResponse) { const r = x.functionResponse; results.push(typeof r.response?.content === 'string' ? r.response.content : JSON.stringify(r.response)); images += JSON.stringify(r.parts ?? []).split('inlineData').length - 1; return; }
    if (x.inlineData) images++;
    if (typeof x.text === 'string' && !x.type) texts.push(x.text);
    if (x.parts) walk(x.parts, inResult);
    if (x.type === 'function_call_output') { results.push(typeof x.output === 'string' ? x.output : x.output.map((c) => c.text ?? '').filter(Boolean).join('\n')); walk(x.output, true); return; }
    if (['image', 'input_image'].includes(x.type)) images++;
    if (['text', 'input_text'].includes(x.type) && !inResult) texts.push(x.text);
    if (x.content && x.type !== 'tool_result') walk(x.content, inResult);
  };
  walk(items);
  const all = texts.join('\n');
  return { texts, results, images, all, ask: /Просьба: ([\s\S]*)$/.exec(all)?.[1]?.trim() ?? '' };
}

function brain(vendor, body) {
  const { results, ask, all } = look(vendor, body);
  const done = results.length;
  const end = (args) => ({ calls: [{ name: 'finish', args }] });
  const last = results.at(-1) ?? '';
  if (/описываете планы/.test(JSON.stringify(body.system ?? body.systemInstruction ?? body.input?.[0] ?? body.instructions ?? ''))) {
    const shots = [...all.matchAll(/План (\d+):/g)].map((m) => ({ shot: Number(m[1]), who: 'цветные полосы', action: 'двигаются по экрану', place: 'заставка', size: 'wide', sign: '' }));
    return { text: JSON.stringify({ shots }) };
  }
  if (/^Отказ/.test(last)) return end({ text: 'Не получилось.', weak: [last.slice(0, 200)] });
  if (/паузы/i.test(ask)) return [{ calls: [{ name: 'remove_pauses', args: { list: true, fillers: 'sounds' } }] }, { calls: [{ name: 'remove_pauses', args: { list: false, fillers: 'sounds' } }] }][done] ?? end({ text: 'Убрал паузы, речь идёт подряд.', assumptions: ['Паузы короче 0.8 с оставил'] });
  if (/переход/i.test(ask)) return done ? end({ text: 'Заменил ближайший переход.', places: [{ at: '1s', label: 'Новый переход' }] }) : (() => { const t = /Ближайшие переходы: (t\d+)/.exec(all)?.[1]; return t ? { calls: [{ name: 'edit', args: { label: 'Заменил переход', ops: [{ command: 'timeline.updateTransition', args: { transitionId: t, type: 'wipe' } }] } }] } : end({ text: 'Переходов здесь нет.' }); })();
  if (/тише|громкость/i.test(ask)) { const c = /Выделено: (c\d+)/.exec(all)?.[1] ?? 'c2'; return done ? end({ text: 'Сделал тише.', remember: /всегда/i.test(ask) ? 'Музыка всегда тише речи' : null }) : { calls: [{ name: 'edit', args: { label: 'Тише', ops: [{ command: 'timeline.setGain', args: { ids: [c], gain: 0.5 } }] } }] }; }
  if (/какой|спроси/i.test(ask)) return done ? end({ text: `Понял: ${last.replace(/^Человек ответил: /, '')}.` }) : { calls: [{ name: 'ask_user', args: { text: 'Какой вариант?', options: ['Первый', 'Второй'] } }] };
  if (/ролик|собери/i.test(ask)) return done ? end({ text: 'Собрал черновик.', weak: ['Музыки в проекте нет'] }) : { calls: [{ name: 'take_on', args: { why: 'Нужно отобрать лучшее из всего материала' } }] };
  if (/где|найди/i.test(ask)) return done ? end({ text: 'Вот что нашлось.', places: [...last.matchAll(/(f\d+) ([\d.]+)s–([\d.]+)s/g)].slice(0, 3).map((m) => ({ file: m[1], at: `${m[2]}s`, to: `${m[3]}s`, label: `${m[2]} с` })) }) : { calls: [{ name: 'search', args: { query: ask } }] };
  return end({ text: `Вы написали: ${ask}` });
}

export async function startStub(port = 0) {
  const queue = [];
  const log = [];
  const server = createServer(async (req, res) => {
    const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    const body = req.method === 'POST' ? JSON.parse((await read(req)) || '{}') : {};
    if (req.url === '/script') { queue.length = 0; queue.push(...body.replies); return send(200, {}); }
    if (req.url === '/log') return send(200, log);
    const vendor = req.url.includes('/messages') ? 'anthropic' : req.url.includes(':generateContent') ? 'google' : 'openai';
    const key = vendor === 'anthropic' ? req.headers['x-api-key'] : vendor === 'google' ? req.headers['x-goog-api-key'] : req.headers.authorization?.replace('Bearer ', '');
    log.push({ vendor, model: body.model ?? /models\/([^:]+)/.exec(req.url)?.[1], at: Date.now(), ...look(vendor, body), tools: (body.tools ?? []).map((t) => t.name), key: !!key, body });
    const r = queue.shift() ?? brain(vendor, body);
    if (r.wait) await new Promise((x) => setTimeout(x, r.wait));
    if (res.destroyed) return;
    if (r.status && vendor === 'google') return send(r.status, { error: { code: r.status, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } });
    if (r.status) return send(r.status, vendor === 'anthropic' ? { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } : { error: { message: 'Server error', type: 'server_error', code: null, param: null } });
    const calls = (r.calls ?? []).map((c) => ({ id: `${++n}`, ...c }));
    const usage = { input: 20_000, cached: 15_000, output: 300 };
    if (vendor === 'anthropic') {
      return send(200, {
        id: `msg_${++n}`, type: 'message', role: 'assistant', model: body.model,
        content: [{ type: 'thinking', thinking: '', signature: `sig-${n}` }, ...(r.text ? [{ type: 'text', text: r.text }] : []), ...calls.map((c) => ({ type: 'tool_use', id: `toolu_${c.id}`, name: c.name, input: c.args }))],
        stop_reason: calls.length ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: usage.input - usage.cached, cache_creation_input_tokens: 0, cache_read_input_tokens: usage.cached, output_tokens: usage.output },
      });
    }
    if (vendor === 'google') {
      return send(200, {
        candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [...(r.text ? [{ text: r.text }] : []), ...calls.map((c) => ({ functionCall: { id: `g_${c.id}`, name: c.name, args: c.args }, thoughtSignature: `sig-${c.id}` }))] } }],
        usageMetadata: { promptTokenCount: usage.input, cachedContentTokenCount: usage.cached, candidatesTokenCount: usage.output, totalTokenCount: usage.input + usage.output },
      });
    }
    send(200, {
      id: `resp_${++n}`, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed', error: null, incomplete_details: null, model: body.model, parallel_tool_calls: true,
      output: [{ type: 'reasoning', id: `rs_${n}`, summary: [], encrypted_content: `enc-${n}` }, ...(r.text ? [{ type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: r.text, annotations: [] }] }] : []),
        ...calls.map((c) => ({ type: 'function_call', id: `fc_${c.id}`, call_id: `call_${c.id}`, name: c.name, arguments: JSON.stringify(c.args), status: 'completed' }))],
      usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: usage.cached }, output_tokens: usage.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: usage.input + usage.output },
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, log, script: (...replies) => { queue.length = 0; queue.push(...replies); }, left: () => queue.length, env: { ANTHROPIC_API_KEY: 'test-a', OPENAI_API_KEY: 'test-o', ANTHROPIC_BASE_URL: `${url}/v1`, OPENAI_BASE_URL: `${url}/v1` }, close: () => { server.closeAllConnections(); server.close(); } };
}
if (process.argv[1]?.endsWith('stub.mjs')) { const s = await startStub(Number(process.argv[2] ?? 4900)); console.log(s.url); }
