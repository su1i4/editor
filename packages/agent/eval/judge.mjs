import { checkInvariants } from '@editor/schema';
import * as t from '@editor/timeline';
import * as a from '../dist/index.js';
import { outside } from './cases.mjs';
import { WORLDS } from './worlds.mjs';

export const LANGUAGES = ['ru', 'ky', 'en'];
/** Одна просьба от начала до конца. think: модель или её запись. Ответ: что не так, пусто значит принято. */
export async function judge(k, language, think, { ask = k.ask[language], world = {}, careful = false, max = 60 } = {}) {
  const p = await WORLDS[k.on][language]();
  const focus = k.focus?.(p) ?? {};
  const w = p.world(ask, { ...world, focus });
  const s = a.openSession(w, null, `0190aaaa-bbbb-7ccc-8ddd-${String(Math.abs(hash(k.id + language))).padStart(12, '0').slice(0, 12)}`, careful);
  const records = [];
  let [cost, model] = [0, ''];
  for (let n = 1; n <= max; n++) {
    const r = await a.step(s, typeof think === 'function' ? think : think.think, n);
    records.push(...r.records);
    if (r.reply) { cost += r.reply.cost ?? 0; model = r.reply.model; }
    if (r.outcome.kind === 'continue') continue;
    if (r.outcome.kind === 'wait' && r.outcome.reason === 'price') { s.state.answer = 'yes'; continue; }
    if (r.outcome.kind !== 'done') return { bad: r.outcome.kind === 'wait' ? `спросил: ${r.outcome.question?.text ?? r.outcome.reason}` : `сдался: ${r.outcome.error}`, records, cost, model };
    const { result } = a.resultOf(s, r.outcome.final, 1);
    // Как вкладка: пачка повторяется на документе человека, и отпечаток обязан совпасть.
    const after = (result.batch?.ops ?? []).reduce((d, o) => t.execute(d, t.COMMANDS.get(o.id), o.args, o.seed), p.doc);
    const c = { p, was: p.doc.sequences[p.id], now: after.sequences[p.id], result, picked: focus.selection?.[0] ?? (k.only === 'picked' ? p.lane('V1')[1].id : undefined) };
    const broken = checkInvariants(after);
    const bad = broken.length ? `документ сломан: ${broken[0]}` : result.batch && t.printOf(p.doc, after, p.id) !== result.batch.print ? 'пачка повторилась иначе' : outside(k, c) || k.check(c) || (result.problems.length ? `проверка: ${result.problems[0].key}` : '');
    return { bad, extra: outside(k, c), records, cost, model, result };
  }
  return { bad: 'не закончил', records, cost, model };
}
const hash = (s) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
