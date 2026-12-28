import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInvariants } from '@editor/schema';
import { saidOn } from '@editor/speech';
import * as t from '@editor/timeline';
import * as a from '../dist/index.js';
import { project, results, S, script } from './world.mjs';

async function go(p, world, think, { careful = false, state = null, max = 80 } = {}) {
  const s = a.openSession(world, state, '0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee', careful);
  const records = [];
  for (let n = 1; n < max; n++) {
    const r = await a.step(s, think, n);
    records.push(...r.records);
    if (r.outcome.kind !== 'continue') return { ...r, records, s, ...(r.outcome.kind === 'done' ? a.resultOf(s, r.outcome.final, 7) : {}) };
  }
  throw new Error('не закончил');
}
/** Как вкладка: повторяет пачку на своём документе. */
const replay = (doc, batch) => batch.ops.reduce((d, o) => t.execute(d, t.COMMANDS.get(o.id), o.args, o.seed), doc);
const said = (p, doc) => saidOn(doc.sequences[p.id], p.transcripts).map((w) => w.text).join(' ');

test('мелкая правка: фраза вырезана по слову, музыка на месте, пачка повторяется в точности', async () => {
  const p = project();
  const { think, seen } = script({ cut_by_text: { remove: [{ phrase: 'p3', quote: 'э-э' }] } }, { finish: { text: 'Убрал «э-э».', places: [{ at: '3s', label: 'Место' }] } });
  const { result, s, records } = await go(p, p.world('Убери э-э'), think);
  assert.ok(result.batch && result.places.length, JSON.stringify(records));
  assert.equal(result.batch.size, 'small');
  assert.equal(result.batch.baseVersion, 7);
  const doc = replay(p.doc, result.batch);
  assert.deepEqual(doc, s.doc, 'вкладка получит тот же документ');
  assert.doesNotMatch(said(p, doc), /э-э/);
  assert.equal(p.world('').base, p.doc, 'исходный документ не тронут');
  assert.equal(Object.values(doc.sequences[p.id].items).filter((i) => i.trackId === p.by('A2')).length, 1, 'музыка не разрезана');
  assert.ok(result.batch.dropped.some((d) => d.text === 'э-э' && d.sound && d.picture));
  assert.deepEqual(result.places[0].at, 3 * S);
  const text = JSON.stringify(seen[0].messages);
  assert.match(text, /p3 .*Ремонт такой квартиры/);
  assert.ok(!text.includes('phrase-'), 'модель видит короткие номера, а не id');
  assert.match(text, /Просьба: Убери э-э/);
});

test('паузы: сначала список, потом один шаг; крупная правка идёт через «до» и «после»', async () => {
  const p = project();
  const { think, seen } = script({ remove_pauses: { list: true } }, { remove_pauses: { list: false } }, { finish: { text: 'Убрал паузы.' } });
  const { result } = await go(p, p.world('Убери паузы'), think);
  assert.match(results(seen[1])[0], /Пауз \d+, лишних слов 1/);
  assert.match(result.batch.label, /убрал паузы: \d+, лишние слова: 1/);
  assert.ok(result.batch.changes.length < -2 * S);
  assert.equal(result.batch.size, 'big', 'ролик стал короче больше чем на четверть');
  assert.deepEqual(checkInvariants(replay(p.doc, result.batch)), []);
});

test('замок, защита, чужая секвенция, закрытые команды: отказ, документ прежний', async () => {
  const p = project();
  p.run(t.updateTrack, { trackId: p.by('A2'), patch: { locked: true } });
  const clip = p.lane('V1')[0].id;
  const tries = [
    { edit: { label: 'x', ops: [{ id: 'timeline.setGain', args: { ids: ['c3'], gain: 0 } }] } },
    { edit: { label: 'x', ops: [{ id: 'timeline.updateTrack', args: { trackId: 'A2', patch: { locked: false } } }] } },
    { edit: { label: 'x', ops: [{ id: 'timeline.setSpeed', args: { ids: ['c1'], speed: 2, ripple: true } }] } },
    { edit: { label: 'x', ops: [{ id: 'library.removeMedia', args: { ids: ['f2'] } }] } },
    { edit: { label: 'x', ops: [{ id: 'project.removeSequence', args: { id: 'q1' } }] } },
    // Первая команда годная, вторая нет: не остаётся ни одной.
    { edit: { label: 'x', ops: [{ id: 'timeline.setGain', args: { ids: ['c2'], gain: 0.5 } }, { id: 'timeline.setGain', args: { ids: ['c99'], gain: 0.5 } }] } },
    { finish: { text: 'Не вышло.' } },
  ];
  const { think } = script(...tries);
  const { records, result, s } = await go(p, p.world('x', { focus: { protect: [clip] } }), think);
  assert.deepEqual(records.slice(0, 6).map((r) => r.ok), [false, false, false, false, false, false], JSON.stringify(records));
  assert.match(records[0].text, /LOCKED/); assert.match(records[1].text, /LOCKED/); assert.match(records[2].text, /PROTECTED/); assert.match(records[3].text, /CLOSED/); assert.match(records[5].text, /Команда 2.*NOT_FOUND/s);
  assert.equal(result.batch, null);
  assert.equal(s.doc, p.doc);
});

test('вопрос останавливает задачу, ответ продолжает её с того же места после перезапуска', async () => {
  const p = project();
  const world = p.world('Поменяй переход');
  const one = await go(p, world, script({ text: 'Смотрю.', ask_user: { text: 'Какой?', options: ['Первый', 'Второй'] } }).think);
  assert.deepEqual(one.outcome, { kind: 'wait', reason: 'question', question: { text: 'Какой?', options: ['Первый', 'Второй'] } });
  const saved = JSON.parse(JSON.stringify(one.s.state));
  saved.answer = 'Второй';
  const { think, seen } = script({ finish: { text: 'Понял.' } });
  const two = await go(p, world, think, { state: saved });
  assert.match(results(seen[0]).at(-1), /Человек ответил: Второй/);
  assert.equal(two.result.text, 'Понял.');
  assert.equal(two.s.state.answer, undefined);
});

test('крупная просьба в быстром режиме: цену подтверждает человек, дальше думает основная модель', async () => {
  const p = project();
  const one = await go(p, p.world('Собери ролик'), script({ take_on: { why: 'Нужно отобрать лучшее' } }).think);
  assert.equal(one.outcome.reason, 'price');
  const { think, seen } = script({ finish: { text: 'Ок' } });
  await go(p, p.world('Собери ролик'), think, { state: { ...one.s.state, answer: 'yes' }, careful: true });
  assert.equal(seen[0].role, 'main');
});

test('расшифровка: ждём, потом повторяем вызов и видим новый материал', async () => {
  const p = project();
  let started = 0;
  const outside = { ...p.world('').outside, startJob: async () => (started++ ? 'done' : 'started') };
  const one = await go(p, p.world('x', { outside }), script({ start_job: { kind: 'speech', files: ['f2'] } }).think);
  assert.deepEqual([one.outcome.kind, one.outcome.reason], ['wait', 'job']);
  const { think, seen } = script();
  await go(p, p.world('x', { outside }), think, { state: one.s.state });
  assert.match(results(seen[0]).at(-1), /материал обновлён/);
});

test('«готово» при проблеме не проходит: два круга, потом названо прямо', async () => {
  const p = project();
  // Дыра посреди ролика: CH-01, стоп для ИИ.
  const hole = { edit: { label: 'дыра', ops: [{ id: 'timeline.removeRange', args: { from: '2s', to: '3s', trackIds: ['V1'], ripple: false } }] } };
  const { think, seen } = script(hole, { finish: { text: 'Готово!' } }, { finish: { text: 'Готово!' } }, { finish: { text: 'Осталась дыра.' } });
  const { result, records } = await go(p, p.world('x'), think);
  assert.equal(records.filter((r) => r.tool === 'finish' && !r.ok).length, 2);
  assert.match(results(seen[2]).at(-1), /CH-01 gap/);
  assert.ok(result.problems.some((x) => x.key === 'gap'));
});

test('пять отказов подряд останавливают, бесконечного круга нет; предел шагов сдаёт лучшее', async () => {
  const p = project();
  const bad = { edit: { label: 'x', ops: [{ id: 'timeline.setGain', args: { ids: ['c77'], gain: 1 } }] } };
  const { think, seen } = script(...Array(9).fill(bad));
  const r = await go(p, p.world('x'), think);
  assert.deepEqual(r.outcome, { kind: 'failed', error: 'STUCK' });
  assert.equal(seen.length, 5);
  assert.match(results(seen[3]).at(-1), /третий отказ подряд/);
  const calm = script({ edit: { label: 'тише', ops: [{ id: 'timeline.setGain', args: { ids: ['c2'], gain: 0.5 } }] } }, ...Array(80).fill({ read_project: {} }));
  const l = await go(p, p.world('x'), calm.think);
  assert.deepEqual([l.outcome.kind, l.result.weak, l.result.batch.ops.length], ['done', ['stopped.LIMIT'], 1]);
  assert.equal(calm.seen.length, 60);
});

test('проект изменили, пока агент ждал: чужая правка рядом не мешает, а сдвинутый монтаж снимает правки', async () => {
  const cut = { edit: { label: 'вырезал', ops: [{ id: 'timeline.removeRange', args: { from: '2s', to: '3s', trackIds: ['V1', 'A1'], ripple: true } }] } };
  // Человек сделал тише другой клип: вырезание ложится туда же.
  const p = project();
  const one = await go(p, p.world('x'), script(cut, { ask_user: { text: '?' } }).think);
  p.run(t.setGain, { ids: [p.lane('A1')[0].id], gain: 0.7 });
  const calm = script({ finish: { text: 'ok' } });
  const two = await go(p, p.world('x'), calm.think, { state: { ...one.s.state, answer: 'да' } });
  assert.doesNotMatch(JSON.stringify(calm.seen[0].messages), /сняты/);
  assert.equal(two.result.batch.ops.length, 1);
  const after = replay(p.doc, two.result.batch);
  assert.equal(t.printOf(p.doc, after, p.doc.sequenceOrder[0]), two.result.batch.print);
  // Человек сдвинул монтаж: команда прошла бы, но вырезала бы другие слова.
  const q = project();
  const three = await go(q, q.world('x'), script(cut, { ask_user: { text: '?' } }).think);
  q.run(t.insertGap ?? t.removeRange, { at: 0, from: 0, to: 240_000, duration: 240_000, trackIds: [q.lane('V1')[0].trackId, q.lane('A1')[0].trackId], ripple: true });
  const { think, seen } = script({ finish: { text: 'ok' } });
  // Просьбу продолжили после сдачи: у каждого вызова в разговоре есть ответ, иначе поставщик его не примет.
  const over = await go(q, q.world('x'), script({ finish: { text: 'раз' } }).think);
  const all = over.s.state.messages.flatMap((m) => m.content);
  assert.deepEqual(all.filter((b) => b.type === 'call').map((b) => b.call.id), all.filter((b) => b.type === 'result').map((b) => b.id));
  const four = await go(q, q.world('x'), think, { state: { ...three.s.state, answer: 'да' } });
  assert.match(JSON.stringify(seen[0].messages), /ваши правки \(1\) сняты/);
  assert.equal(four.result.batch, null);
});

test('готовые инструменты: субтитры, кадр 9:16, звук, фразы keep и move', async () => {
  const p = project();
  const { think } = script(
    { make_captions: { words: 2, active: true, size: 6 } }, { reframe: { format: '9:16' } }, { mix_audio: {} }, { cut_by_text: { move: { phrase: 'p4', before: 'p1' } } }, { cut_by_text: { keep: ['p4', 'p3'] } }, { finish: { text: 'ok' } });
  const { records, result, s } = await go(p, p.world('x'), think);
  assert.ok(records.every((r) => r.ok), JSON.stringify(records.filter((r) => !r.ok), null, 1));
  const q = s.doc.sequences[p.id];
  assert.deepEqual([q.width, q.height], [1080, 1920]);
  const face = Object.values(q.items).find((i) => i.kind === 'media' && q.tracks[i.trackId].kind === 'video');
  assert.ok(face.motion.fit === 'fill' && face.motion.x.value > 1, 'лицо слева, поэтому картинка уехала вправо');
  const music = Object.values(q.items).find((i) => i.mediaRefId === 'song');
  assert.ok(music.audio.gain.keys.length > 2 && music.audio.gain.value < 0.4, 'музыка тише и приглушается');
  assert.match(said(p, s.doc), /^А сколько это длится по времени\? э-э Ремонт/);
  assert.equal(result.batch.size, 'big');
  assert.deepEqual(replay(p.doc, result.batch), s.doc);
  const styled = await go(p, { ...p.world('крупнее'), base: s.doc }, script((r) => { assert.match(JSON.stringify(r.messages), /RU \(субтитры ru, размер 6/); return { edit: { label: 'крупнее', ops: [{ id: 'timeline.setCaptionTrack', args: { trackId: 'RU', style: { style: { size: 7.2 } } } }] } }; }, { finish: { text: 'ok' } }).think);
  assert.equal(Object.values(styled.s.doc.sequences[p.id].tracks).find((x) => x.name === 'RU').captions.style.size, 7.2);
  assert.equal(styled.result.batch.size, 'small');
});

test('дубли: повтор найден, лучший назван. Почему этот фрагмент: из журнала', async () => {
  const p = project();
  const { think, seen } = script({ read_material: { file: 'f1', what: 'takes' }, read_history: { file: 'f1' } }, { finish: { text: 'ok', decisions: [{ part: 'p3', use: true, reason: 'про цену' }] } });
  const { decisions } = await go(p, p.world('x', { decisions: [{ mediaRefId: 'talk', from: 0, to: S, action: 'drop', reason: 'вступление', when: '27.12' }] }), think);
  const [takes, history] = results(seen[1]);
  assert.match(takes, /Повтор 2 раза, чище p\d/);
  assert.match(history, /27\.12 выброшено f1 0s–1s: вступление/);
  assert.deepEqual([decisions[0].mediaRefId, decisions[0].action, decisions[0].reason], ['talk', 'use', 'про цену']);
});

test('«c12» в титре остаётся титром, а секунды и номера становятся временем и id', () => {
  const p = project();
  const r = new a.Refs();
  r.learn(p.doc, p.id);
  const out = r.decode({ trackId: 'V1', at: '1.5s', ids: ['c1', 'c2'], text: { content: 'c1' }, name: 'V1' }, p.seq());
  assert.deepEqual(out, { trackId: p.by('V1'), at: 1.5 * S, ids: [r.real('c1'), r.real('c2')], text: { content: 'c1' }, name: 'V1' });
  const again = new a.Refs(r.save());
  assert.equal(again.short(r.real('c2'), 'c'), 'c2');
  assert.equal(again.short('new', 'c'), `c${r.save().filter(([k]) => k[0] === 'c').length + 1}`);
});

test('10 000 случайных пачек, половина с мусором: документ цел, отказ не меняет ничего, замок держится', { timeout: 300_000 }, async () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pickOne = (l) => l[Math.floor(rnd() * l.length)];
  const junk = () => pickOne([null, -5, 1e12, '', 'c999', '3s', {}, [], [null], 'V1', true, { x: 1 }, 'x'.repeat(500), NaN]);
  let [done, refused] = [0, 0];
  for (let round = 0; round < 20; round++) {
    const p = project();
    p.run(t.updateTrack, { trackId: p.by('A2'), patch: { locked: true } });
    const guard = p.lane('V1')[0].id;
    const s = a.openSession(p.world('x', { focus: { protect: round % 2 ? [guard] : [] } }), null, `run-${round}`, false);
    const edit = a.TOOLS.find((x) => x.name === 'edit');
    const music = p.lane('A2')[0];
    for (let n = 0; n < 500; n++) {
      const clips = Object.values(s.doc.sequences[p.id].items).map((i) => s.refs.short(i.id, 'c'));
      const some = () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pickOne(clips) ?? 'c1');
      const at = () => `${(rnd() * 25).toFixed(2)}s`;
      const good = [
        { id: 'timeline.setGain', args: { ids: some(), gain: rnd() * 2 } }, { id: 'timeline.splitItems', args: { ids: clips, at: at() } }, { id: 'timeline.moveItems', args: { ids: some(), delta: `${(rnd() * 6 - 3).toFixed(2)}s`, mode: pickOne(['overwrite', 'insert']) } },
        { id: 'timeline.trimItems', args: { ids: some(), edge: pickOne(['start', 'end']), delta: `${(rnd() * 2 - 1).toFixed(2)}s`, ripple: rnd() < 0.5 } }, { id: 'timeline.removeItems', args: { ids: some(), ripple: rnd() < 0.5 } }, { id: 'timeline.setSpeed', args: { ids: some(), speed: 0.5 + rnd() * 2, ripple: rnd() < 0.5 } },
        { id: 'timeline.placeClips', args: { at: at(), mode: pickOne(['overwrite', 'insert']), clips: [{ trackId: pickOne(['V1', 'V2']), mediaRefId: 'f2', sourceIn: at(), duration: '2s', audio: false }] } },
        { id: 'timeline.addEffect', args: { ids: some(), type: 'blur' } }, { id: 'timeline.removeRange', args: { from: at(), to: at(), trackIds: ['V1', 'A1'], ripple: true } }, { id: 'timeline.swapItems', args: { id: pickOne(clips), direction: 'left' } }, { id: 'timeline.setFade', args: { ids: some(), edge: 'in', duration: '0.5s' } },
      ];
      const ops = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => structuredClone(pickOne(good)));
      if (rnd() < 0.5) { const o = pickOne(ops); if (rnd() < 0.3) o.id = pickOne([...t.COMMANDS.keys(), 'нет.такой']); o.args[pickOne([...Object.keys(o.args), 'лишнее'])] = junk(); }
      const before = s.doc;
      const [frozen, count] = [JSON.stringify(before), s.state.ops.length];
      const args = edit.args.safeParse({ label: 'x', ops });
      const r = args.success ? edit.run(s, args.data) : { ok: false };
      if (r.ok) { done++; assert.deepEqual(checkInvariants(s.doc), []); } else { refused++; assert.equal(s.doc, before); assert.equal(s.state.ops.length, count); }
      assert.equal(JSON.stringify(before), frozen);
      assert.deepEqual(s.doc.sequences[p.id].items[music.id], music, 'клип под замком не тронут');
      if (Object.keys(s.doc.sequences[p.id].items).length < 4 || Object.keys(s.doc.sequences[p.id].items).length > 60) { s.doc = s.world.base; s.state.ops = []; }
    }
  }
  assert.ok(done > 1500 && refused > 3000, `${done} выполнено, ${refused} отказов`);
});
