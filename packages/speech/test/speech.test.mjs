import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProjectDoc, readTranscript } from '@editor/schema';
import * as t from '@editor/timeline';
import { captionFaults, captionRules, checkMontage } from '@editor/checks';
import * as s from '../dist/index.js';

const S = 240_000;
/** «слово» 0.3 с, «|» пауза 1 с, «_» короткая пауза 0.2 с, «2:» говорящий, «*» слово вне чистовика. Между словами 0.05 с. */
function speak(text, { language = 'ru', speech = true } = {}) {
  let [at, speaker] = [0.5, 0];
  const words = [];
  for (const token of text.split(' ')) {
    if (token === '|') { at += 1; continue; }
    if (token === '_') { at += 0.2; continue; }
    if (/^\d:$/.test(token)) { speaker = +token[0] - 1; continue; }
    const extra = token.startsWith('*');
    const word = extra ? token.slice(1) : token;
    const long = Math.max(0.12, word.length * 0.06);
    words.push([Math.round(at * S), Math.round((at + long) * S), word, speaker, extra ? 1 : 0]);
    at += long + 0.05;
  }
  return readTranscript({ version: 1, model: 'm', language, duration: Math.round((at + 1) * S), speakers: 2, words, speech: speech ? words.map((w) => [w[0], w[1]]) : [] });
}
function project(tr, preset = 'youtube1080') {
  let doc = createProjectDoc({ sequenceName: 's', preset, frameRate: '25' });
  const id = doc.sequenceOrder[0];
  let n = 0;
  const run = (c, a) => { doc = t.execute(doc, c, { sequenceId: id, ...a }, `s${n++}`); };
  const by = (name) => Object.values(doc.sequences[id].tracks).find((x) => x.name === name).id;
  doc = t.execute(doc, t.addMedia, { id: 'm', assetId: 'x', name: 'm', kind: 'video', hasAudio: true, duration: tr.duration, interpretation: {} });
  doc = t.execute(doc, t.addMedia, { id: 'song', assetId: 'y', name: 'song', kind: 'audio', hasAudio: true, duration: 600 * S, interpretation: {} });
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('V1'), mediaRefId: 'm', sourceIn: 0, duration: tr.duration, audio: false }, { trackId: by('A1'), mediaRefId: 'm', sourceIn: 0, duration: tr.duration, audio: true }] });
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('A2'), mediaRefId: 'song', sourceIn: 0, duration: tr.duration, audio: true }] });
  const seq = () => doc.sequences[id];
  return { run, by, seq, id, said: () => s.saidOn(seq(), { m: tr }), text: () => s.saidOn(seq(), { m: tr }).map((w) => w.text).join(' '), get doc() { return doc; } };
}

test('слова на таймлайне: порядок, скорость, выключенная дорожка, один файл на двух дорожках', () => {
  const tr = speak('раз два три четыре пять');
  const p = project(tr);
  assert.equal(p.text(), 'раз два три четыре пять');
  assert.deepEqual(p.said().map((w) => [w.from, w.to]), tr.words.map((w) => [w.from, w.to]));
  p.run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: p.by('A2'), mediaRefId: 'm', sourceIn: 0, duration: tr.duration, audio: true }] });
  assert.equal(p.said().length, 5, 'левый и правый канал не двоят слова');
  p.run(t.setSpeed, { ids: Object.keys(p.seq().items), speed: 2, ripple: true });
  assert.ok(Math.abs(p.said()[4].from - tr.words[4].from / 2) < 3);
  p.run(t.updateTrack, { trackId: p.by('A1'), patch: { muted: true } });
  p.run(t.updateTrack, { trackId: p.by('A2'), patch: { muted: true } });
  assert.equal(p.said().length, 0);
});

test('удалить предложение: остальные слова целы и на своих местах, пауза между соседями прежняя', () => {
  const tr = speak('Первое предложение тут. _ Второе лишнее совсем. _ Третье остаётся. | И последнее.');
  const p = project(tr);
  const words = p.said();
  const spans = s.spansOfWords(words, [3, 4, 5], p.seq());
  assert.equal(spans.length, 1);
  const keep = s.backgroundTracks(p.seq(), { m: tr });
  assert.deepEqual(keep, [p.by('A2')], 'музыка остаётся на месте, звук камеры нет');
  p.run(t.removeRanges, { ranges: spans, trackIds: [p.by('A1')], keep });
  assert.equal(p.text(), 'Первое предложение тут. Третье остаётся. И последнее.');
  const now = p.said();
  assert.ok(Math.abs(now[3].from - now[2].to - (words[3].from - words[2].to)) <= S / 25, 'пауза прежняя');
  for (const w of now) { const old = words.find((x) => x.index === w.index); assert.equal(w.to - w.from, old.to - old.from, `${w.text} цело`); }
  assert.equal(Object.values(p.seq().items).filter((i) => i.trackId === p.by('A2')).length, 1);
  assert.deepEqual(checkMontage({ doc: p.doc, sequenceId: p.id, words: { m: tr.words } }).filter((x) => x.key === 'wordCut'), [], 'ни одного обрезанного слова');
});

test('любой набор слов вырезается без потерь соседей', () => {
  let seed = 11;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const tr = speak(Array.from({ length: 120 }, (_, i) => `${['да', 'слово', 'длинное-слово', 'а'][rnd(4)]}${i}${rnd(6) ? '' : '.'}${rnd(9) ? '' : ' |'}`).join(' '));
  for (let k = 0; k < 40; k++) {
    const p = project(tr);
    const words = p.said();
    const drop = new Set(Array.from({ length: 1 + rnd(40) }, () => rnd(words.length)));
    p.run(t.removeRanges, { ranges: s.spansOfWords(words, drop, p.seq()), trackIds: [p.by('A1')], keep: [p.by('A2')] });
    assert.deepEqual(p.said().map((w) => w.index), words.filter((_, i) => !drop.has(i)).map((w) => w.index));
  }
});

test('переставить абзац: слова едут вместе, ничего не теряется', () => {
  const tr = speak('Раз два три. | | 2: Четыре пять. | | 1: Шесть семь восемь.');
  const p = project(tr);
  const words = p.said();
  const ps = s.paragraphsOf(words);
  assert.deepEqual(ps.map((x) => [x.from, x.to, x.speaker]), [[0, 3, 0], [3, 5, 1], [5, 8, 0]]);
  const span = s.spanOf(words, ps[2].from, ps[2].to, p.seq());
  p.run(t.moveRange, { from: span.from, to: span.to, at: 0, trackIds: [p.by('A1')], keep: [p.by('A2')] });
  assert.equal(p.text(), 'Шесть семь восемь. Раз два три. Четыре пять.');
});

test('паузы: список, сумма, остаток тишины, чужой звук и смех не трогаем', () => {
  const tr = speak('Раз | | два _ три | четыре');
  // Между «раз» и «два» кто-то засмеялся: слов нет, голос есть.
  const p = project(tr);
  const o = { min: 0.8 * S, keep: 0.2 * S, background: [p.by('A2')] };
  const pauses = s.pausesOf(p.seq(), p.said(), { m: tr }, o);
  assert.equal(pauses.length, 3, 'две внутри и хвост');
  const before = p.said();
  p.run(t.removeRanges, { ranges: pauses, trackIds: [p.by('A1')], keep: [p.by('A2')] });
  assert.equal(p.text(), 'Раз два три четыре');
  const after = p.said();
  assert.ok(Math.abs(after[1].from - after[0].to - 0.2 * S) <= S / 12, String((after[1].from - after[0].to) / S));
  assert.equal(after[2].from - after[1].to, before[2].from - before[1].to, 'короткая пауза осталась');
  assert.deepEqual(s.pausesOf(p.seq(), after, { m: tr }, { ...o, min: 0.4 * S }).filter((x) => x.from > 0), []);

  const q = project(tr);
  const laugh = { ...tr, speech: [...tr.speech, { from: tr.words[0].to + S * 0.7, to: tr.words[0].to + S * 1.2 }].sort((a, b) => a.from - b.from) };
  assert.equal(s.pausesOf(q.seq(), q.said(), { m: laugh }, { ...o, min: 0.9 * S, background: [q.by('A2')] }).length, 2, 'пауза со смехом распалась на короткие');
  assert.equal(s.pausesOf(q.seq(), q.said(), { m: tr }, { ...o, background: [] }).length, 0, 'под неизвестным звуком паузы не ищем');
});

test('слова-паразиты: звуки, запинки, присказки, а нужные слова целы', () => {
  const list = (text, language = 'ru') => { const p = project(speak(text, { language })); return s.fillersOf(p.said(), () => language).map((f) => `${f.kind}:${f.text}`); };
  assert.deepEqual(list('Э-э, я я хочу *эм сказать, как бы, что ну короче всё очень очень хорошо. Да да, 5 5'), ['sound:Э-э,', 'repeat:я', 'sound:эм', 'word:как бы,', 'word:ну', 'word:короче']);
  assert.deepEqual(list('Ыы жанагы акырын акырын басып келди', 'ky'), ['sound:Ыы', 'word:жанагы']);
  assert.deepEqual(list('Um so you know I I like it', 'en'), ['sound:Um', 'word:you know', 'repeat:I', 'word:like']);
});

test('поиск слова', () => {
  const w = project(speak('Сегодня едем в горы. Горы высокие, горный воздух')).said();
  assert.deepEqual(s.findWords(w, 'гор'), [3, 4, 6]);
  assert.deepEqual(s.findWords(w, 'в гор'), [2]);
  assert.deepEqual([s.findWords(w, '  '), s.findWords(w, 'море')], [[], []]);
});

const long = 'Сегодня мы поговорим о том, как снимать видео на телефон. _ Это проще, чем кажется, если знать пять простых правил и не торопиться. | Первое правило: держите телефон двумя руками и не дышите на объектив. 2: А второе? _ 1: Второе правило про свет, без него картинка получается серой и скучной.';
test('автосубтитры: каждое слово на месте, правила соблюдены, рвутся по смыслу', () => {
  for (const [text, language] of [[long, 'ru'], ['Бүгүн биз телефон менен видео тартуу тууралуу сүйлөшөбүз. _ Бул ойлогондон оңой, эгер беш жөнөкөй эрежени билсеңиз жана шашпасаңыз. | Биринчи эреже: телефонду эки колуңуз менен кармаңыз.', 'ky'], ['Today we talk about shooting video on a phone. _ It is easier than it looks if you know five simple rules and take your time. | Rule one: hold the phone with both hands.', 'en']]) {
    for (const preset of ['youtube1080', 'reels']) {
      const p = project(speak(text, { language }), preset);
      const rules = captionRules(p.seq());
      const said = p.said();
      const cues = s.captionsFrom(said, { rules, step: 9600 });
      assert.equal(cues.map((c) => c.text.replace(/\n/g, ' ')).join(' '), said.map((w) => w.text).join(' '));
      cues.forEach((c, n) => {
        assert.equal(c.words.length, c.text.split(/\s+/).length);
        assert.ok(c.end > c.start && c.start % 9600 === 0 && c.end % 9600 === 0);
        if (cues[n + 1]) assert.ok(c.end <= cues[n + 1].start, `${c.text} / ${cues[n + 1].text}`);
        assert.ok(c.text.split('\n').length <= rules.lines && c.text.split('\n').every((l) => l.length <= rules.chars), c.text);
        assert.ok(!/(^|\s)(в|на|и|не|о)$/i.test(c.text), `висит предлог: ${c.text}`);
      });
      p.run(t.addCaptionTrack, { language, name: 'CC', cues: cues.map(({ speaker, ...c }) => ({ ...c, speaker: `Говорящий ${speaker + 1}` })) });
      const caps = Object.values(p.seq().items).filter((i) => i.caption).sort((a, b) => a.start - b.start);
      assert.equal(caps.length, cues.length);
      const bad = caps.flatMap((c, n) => captionFaults(c, caps[n + 1], p.seq()).map((f) => `${f}: ${c.caption.content}`)).filter((f) => !f.startsWith('lines'));
      assert.ok(bad.length <= 1, `${preset} ${language}: ${bad.join(' | ')}`);
      for (const c of caps) c.caption.words.forEach(([a], k) => { const w = said.find((x) => Math.abs(x.from - c.start - a) < 5 && x.text === c.caption.content.split(/\s+/)[k]); assert.ok(w, c.caption.content); });
    }
  }
});
test('по одному-три слова, чужая реплика отдельно, э-э в субтитры не попадает', () => {
  const p = project(speak('*э Раз два три четыре пять шесть семь. 2: Да.'), 'reels');
  const cues = s.captionsFrom(p.said(), { rules: captionRules(p.seq()), step: 9600, maxWords: 3 });
  assert.ok(cues.every((c) => c.words.length <= 3) && cues.length <= 5, JSON.stringify(cues.map((c) => c.text)));
  assert.deepEqual([cues[0].text.startsWith('Раз'), cues.at(-1).text, cues.at(-1).speaker], [true, 'Да.', 1]);
  assert.deepEqual([s.keywordsOf('Скидка 30 процентов сегодня'), s.keywordsOf('мы едем смотреть водопад Абшыр-Ата'), s.keywordsOf('ну да')], [[1], [4], []]);
});

test('монтаж не склеивает абзацы одного голоса', () => {
  const tr = speak('раз два. | | три четыре. | | пять шесть.');
  const p = project(tr);
  const lines = () => { const w = p.said(); return s.paragraphsOf(w).map((x) => w.slice(x.from, x.to).map((y) => y.text).join(' ')); };
  assert.deepEqual(lines(), ['раз два.', 'три четыре.', 'пять шесть.']);
  p.run(t.moveRange, { ...s.spanOf(p.said(), 4, 6, p.seq()), at: 0, trackIds: [p.by('A1')], keep: [p.by('A2')] });
  assert.deepEqual(lines(), ['пять шесть.', 'раз два.', 'три четыре.']);
});
