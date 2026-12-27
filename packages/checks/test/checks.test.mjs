import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProjectDoc, defaultExport, defaultGraphic, defaultText, resolveExport, VIDEO_TRANSITIONS } from '@editor/schema';
import * as t from '@editor/timeline';
import * as c from '../dist/index.js';

const F = 9600; // 25 к/с
const SEC = 25 * F;
function setup() {
  let doc = createProjectDoc({ sequenceName: 's', preset: 'youtube1080', frameRate: '25' });
  const sequenceId = doc.sequenceOrder[0];
  for (const [id, more] of [['a', { kind: 'video', hasAudio: true, duration: 1000 * F }], ['b', { kind: 'video', hasAudio: true, duration: 1000 * F }], ['song', { kind: 'audio', hasAudio: true, duration: 3000 * F }]]) doc = t.execute(doc, t.addMedia, { id, assetId: `x-${id}`, name: `${id}.mp4`, interpretation: {}, ...more });
  const box = {
    get doc() { return doc; }, sequenceId, get seq() { return doc.sequences[sequenceId]; },
    run(cmd, a) { doc = t.execute(doc, cmd, { sequenceId, ...a }); return box; },
    clip(ref, at, from, len) { return box.run(t.placeClips, { at: at * F, mode: 'overwrite', clips: [['video', false], ['audio', true]].map(([kind, audio]) => ({ trackId: box.track(kind), mediaRefId: ref, sourceIn: from * F, duration: len * F, audio })) }); },
    track(kind, n = 0) { return box.seq.trackOrder.filter((x) => box.seq.tracks[x].kind === kind)[n]; },
    video(n) { return Object.values(box.seq.items).filter((i) => i.trackId === box.track('video')).sort((a, b) => a.start - b.start)[n]; },
    check(more = {}) { return c.checkMontage({ doc, sequenceId, ...more }); },
    keys(more) { return box.check(more).map((p) => p.key); },
    /** Кнопка «Исправить»: те же команды, что и у человека. */
    fix(p) { for (const f of p.fix) doc = t.execute(doc, t.COMMANDS.get(f.id), { sequenceId, ...f.args }); return box; },
  };
  return box;
}
const good = () => setup().clip('a', 0, 100, 100).clip('b', 100, 100, 100);

test('чистый монтаж замечаний не даёт', () => assert.deepEqual(good().check(), []));

test('CH-01: пустое место, закрывается кнопкой; пробел в один кадр не в счёт', () => {
  const b = setup().clip('a', 0, 100, 50).clip('b', 60, 100, 50);
  const [p] = b.check();
  assert.deepEqual([p.rule, p.at / F, p.to / F, p.level, p.strict], ['CH-01', 50, 60, 'warn', 'stop']);
  assert.deepEqual(b.fix(p).check(), []);
  assert.deepEqual(setup().clip('a', 0, 100, 50).clip('b', 51, 100, 50).check(), []);
  // Титр поверх пробела: место не пустое.
  const titled = setup().clip('a', 0, 100, 50).clip('b', 60, 100, 50);
  titled.run(t.addGraphic, { trackId: titled.track('video', 1), at: 45 * F, duration: 20 * F, text: defaultText('Привет'), graphic: defaultGraphic({}) });
  assert.deepEqual(titled.check(), []);
});

test('CH-02, CH-04, CH-10: вспышка, повтор, затянутый план', () => {
  const b = setup().clip('a', 0, 100, 50).clip('b', 50, 100, 4).clip('a', 54, 120, 50);
  assert.deepEqual(b.keys(), ['flash', 'repeat']);
  assert.equal(b.check()[1].itemId, b.video(2).id);
  assert.deepEqual(good().keys({ norms: { maxShot: 3 * SEC } }), ['longShot', 'longShot']);
  // Картинка в картинке: тот же кадр виден дважды одновременно.
  const pip = setup().clip('a', 0, 100, 50);
  pip.run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: pip.track('video', 1), mediaRefId: 'a', sourceIn: 100 * F, duration: 50 * F, audio: false }] });
  assert.deepEqual(pip.keys(), []);
});

test('CH-03: рез внутри слова, кнопка ставит его на границу', () => {
  const words = { a: [{ from: 90 * F, to: 98 * F, text: 'раз' }, { from: 110 * F, to: 130 * F, text: 'середина' }, { from: 195 * F, to: 210 * F, text: 'обрыв' }, { from: 260 * F, to: 280 * F, text: 'дальше' }] };
  const b = good();
  const found = b.check({ words });
  assert.deepEqual(found.map((p) => [p.key, p.values.word]), [['wordCut', 'обрыв']]);
  b.fix(found[0]);
  assert.deepEqual(b.keys({ words }), []);
  // Разрезали и оставили встык: слово целое.
  const cut = setup().clip('a', 0, 100, 100);
  cut.run(t.splitItems, { ids: Object.keys(cut.seq.items), at: 20 * F });
  assert.deepEqual(cut.check({ words: { a: words.a.slice(0, 2) } }), []);
  assert.equal(c.cutWord(words.a, 110 * F + 239), null, 'на край в пределах 40 мс не жалуемся');
});

test('CH-05, CH-15: длина и обязательное из задания', () => {
  assert.deepEqual(good().keys({ brief: { target: 8 * SEC } }), []);
  assert.deepEqual(good().keys({ brief: { target: 10 * SEC } }), ['length']);
  const brief = { files: [{ id: 'song', name: 'song.mp3' }, { id: 'a', name: 'a' }], phrases: [{ mediaRefId: 'a', from: 120 * F, to: 150 * F, text: 'есть' }, { mediaRefId: 'a', from: 180 * F, to: 260 * F, text: 'нет' }] };
  assert.deepEqual(good().check({ brief }).map((p) => [p.key, Object.values(p.values)[0]]), [['fileAbsent', 'song.mp3'], ['phraseAbsent', 'нет']]);
});

test('CH-06, CH-07: субтитры', () => {
  const b = good();
  const cue = (start, end, text) => ({ start: start * F, end: end * F, text });
  b.run(t.addCaptionTrack, { language: 'ru', name: 'RU', cues: [cue(0, 50, 'Привет, это нормальная реплика'), cue(50, 60, 'А эту за четыре десятых секунды никто прочитать не успеет'), cue(60, 170, 'Здесь слишком много слов, они не поместятся в две строки, потому что автор вообще забыл, что субтитры читают глазами, и написал целый абзац вместо фразы'), cue(180, 190, 'Да')] });
  assert.deepEqual(b.keys(), ['captionFast', 'captionShort', 'captionFast', 'captionLines', 'captionShort']);
  const track = b.track('caption');
  b.run(t.setCaptionTrack, { trackId: track, style: { margin: 1 } });
  const zone = b.check().find((p) => p.key === 'captionZone');
  assert.ok(!b.fix(zone).keys().includes('captionZone'));
  const lost = b.check({ missingLetters: (_f, text) => [...text].filter((x) => 'ңөү'.includes(x)) });
  assert.ok(!lost.some((p) => p.key === 'letters'));
  b.run(t.addCaption, { trackId: track, at: 172 * F, duration: 8 * F, content: 'өң' });
  assert.equal(b.check({ missingLetters: (_f, text) => [...text].filter((x) => 'ңөү'.includes(x)) }).find((p) => p.key === 'letters').values.letters, 'ө ң');
});

test('CH-06: сдвиг субтитра от речи больше 200 мс', () => {
  const words = { a: [{ from: 120 * F, to: 130 * F, text: 'Привет,' }, { from: 132 * F, to: 140 * F, text: 'мир' }] };
  const at = (start) => { const b = good(); b.run(t.addCaptionTrack, { language: 'ru', name: 'RU', cues: [{ start: start * F, end: (start + 40) * F, text: 'Привет, мир' }] }); return b.keys({ words }); };
  assert.deepEqual([at(20), at(24), at(26), at(15)], [[], [], ['captionShift'], []]);
});

test('CH-08, CH-09, CH-11, CH-13, CH-16: по замерам', () => {
  const b = good();
  assert.deepEqual(b.keys({ measured: { lufs: -14.6, peakDb: -2 } }), []);
  const [q] = b.check({ measured: { lufs: -20, peakDb: -9 } });
  b.fix(q);
  assert.ok(Math.abs(20 * Math.log10(b.seq.master.gain.value) - 6) < 0.01);
  assert.equal(b.check({ measured: { lufs: -20, peakDb: -3 } })[0].fix, undefined, 'поднять нельзя: пик выйдет за норму');
  assert.deepEqual(b.keys({ measured: { peakDb: 0.2, dark: [{ from: 0, to: SEC }], frozen: [{ from: 0, to: 0.4 * SEC }], hot: [{ from: 0, to: 2 * SEC }], faceCut: [{ from: SEC, to: 2 * SEC }], balance: [{ from: 0, to: SEC, itemId: 'x', db: 5 }, { from: 0, to: SEC, itemId: 'x', db: 15 }] } }).sort(), ['dark', 'faceCut', 'hot', 'musicLoud', 'peak']);
});

test('CH-12: переходу мало материала, кнопка укорачивает или убирает', () => {
  const b = setup().clip('a', 0, 940, 60).clip('b', 60, 0, 60);
  const cut = { trackId: b.track('video'), fromItemId: b.video(0).id, toItemId: b.video(1).id };
  b.run(t.addTransition, { cuts: [cut], type: VIDEO_TRANSITIONS[0], duration: 20 * F, align: 'center', missing: 'repeat' });
  const p = b.check().find((x) => x.key === 'transitionShort');
  assert.ok(p);
  assert.deepEqual(b.fix(p).keys(), []);
});

test('настройки файла: пропавший и незагруженный исходник, пробелы, размер, тишина', () => {
  const b = setup().clip('a', 0, 100, 50).clip('b', 60, 100, 50);
  const run = (o = {}, stateOf = () => 'ready') => c.checkExport({ doc: b.doc, sequenceId: b.sequenceId, ranges: [{ from: 0, to: 110 * F }], settings: resolveExport(defaultExport({ format: 'h264', ...o }), b.seq), stateOf }).map((p) => `${p.level}:${p.key}`);
  assert.deepEqual(run(), ['warn:gaps']);
  assert.deepEqual(run({}, (id) => (id === 'a' ? 'missing' : 'uploading')), ['stop:missing', 'stop:uploading', 'warn:gaps']);
  b.run(t.updateTrack, { trackId: b.track('audio'), patch: { muted: true } });
  assert.deepEqual(run(), ['warn:gaps', 'warn:silent']);
  assert.deepEqual(run({ format: 'mp3' }), ['stop:silent']);
});

test('куски для экспорта: удары музыки не режут ролик', () => {
  const m = (at, kind, duration = 0) => ({ id: `${at}`, at, duration, name: `${at}`, color: 'amber', kind, note: '' });
  const o = { end: 100, marks: { in: null, out: null }, selected: [] };
  assert.deepEqual(c.rangesOf('markers', { ...o, markers: [m(10, 'beat'), m(20, 'note'), m(60, 'note', 10)] }).map((r) => [r.from, r.to]), [[20, 60], [60, 70]]);
  assert.deepEqual(c.emptySpans([{ start: 10, duration: 20 }, { start: 25, duration: 10 }], 0, 40), [{ from: 0, to: 10 }, { from: 35, to: 40 }]);
});

test('3000 клипов проверяются быстро', () => {
  const b = setup();
  const items = {};
  for (let i = 0; i < 3000; i++) items[`i${i}`] = { ...good().video(0), id: `i${i}`, start: i * 30 * F, duration: 30 * F, sourceIn: ((i * 37) % 900) * F, linkId: undefined };
  const track = b.track('video');
  for (const i of Object.values(items)) i.trackId = track;
  const doc = { ...b.doc, sequences: { [b.sequenceId]: { ...b.seq, items } } };
  const t0 = performance.now();
  c.checkMontage({ doc, sequenceId: b.sequenceId });
  assert.ok(performance.now() - t0 < 1500, `${performance.now() - t0} мс`);
});
