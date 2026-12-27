import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProjectDoc } from '@editor/schema';
import * as t from '../dist/index.js';

const F = 9600; // кадр при 25 к/с
function setup(clips = 1) {
  let doc = createProjectDoc({ sequenceName: 's', preset: 'square', frameRate: '25' });
  const id = doc.sequenceOrder[0];
  const run = (c, a) => { doc = t.execute(doc, c, { sequenceId: id, ...a }, `s${n++}`); };
  let n = 0;
  doc = t.execute(doc, t.addMedia, { id: 'm', assetId: 'x', name: 'm', kind: 'video', hasAudio: true, duration: 1000 * F, interpretation: {} });
  doc = t.execute(doc, t.addMedia, { id: 'song', assetId: 'y', name: 'song', kind: 'audio', hasAudio: true, duration: 1000 * F, interpretation: {} });
  const by = (name) => Object.values(doc.sequences[id].tracks).find((x) => x.name === name).id;
  for (let i = 0; i < clips; i++) run(t.placeClips, { at: i * 100 * F, mode: 'overwrite', clips: [{ trackId: by('V1'), mediaRefId: 'm', sourceIn: i * 100 * F, duration: 100 * F, audio: false }, { trackId: by('A1'), mediaRefId: 'm', sourceIn: i * 100 * F, duration: 100 * F, audio: true }] });
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('A2'), mediaRefId: 'song', sourceIn: 0, duration: clips * 100 * F, audio: true }] });
  const seq = () => doc.sequences[id];
  const show = (name) => Object.values(seq().items).filter((i) => i.trackId === by(name)).sort((a, b) => a.start - b.start).map((i) => [i.start / F, i.duration / F, i.sourceIn / F]);
  return { run, by, seq, show, get doc() { return doc; } };
}

test('много участков разом: материал на месте, музыка цела, связки целы', () => {
  const p = setup();
  p.run(t.removeRanges, { ranges: [{ from: 50 * F, to: 60 * F }, { from: 10 * F, to: 20 * F }, { from: 15 * F, to: 25 * F }, { from: 90 * F, to: 90 * F }], trackIds: [p.by('A1')], keep: [p.by('A2')] });
  const want = [[0, 10, 0], [10, 25, 25], [35, 40, 60]];
  assert.deepEqual([p.show('V1'), p.show('A1'), p.show('A2')], [want, want, [[0, 100, 0]]]);
  const links = Object.values(p.seq().items).filter((i) => i.trackId !== p.by('A2')).map((i) => [i.start, i.linkId]).sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < links.length; i += 2) assert.equal(links[i][1], links[i + 1][1]);
  assert.throws(() => p.run(t.removeRanges, { ranges: [{ from: 5, to: 5 }], trackIds: [] }), { reason: 'NOTHING' });
});

test('кусок переезжает вперёд и назад, соседи смыкаются', () => {
  for (const [from, to, at, want] of [[100, 200, 0, [100, 0, 200]], [0, 100, 300, [100, 200, 0]], [120, 150, 20, null]]) {
    const p = setup(3);
    const before = p.show('V1').reduce((n, x) => n + x[1], 0);
    p.run(t.moveRange, { from: from * F, to: to * F, at: at * F, trackIds: [p.by('V1')], keep: [p.by('A2')] });
    assert.deepEqual(p.show('V1'), p.show('A1'));
    assert.equal(p.show('V1').reduce((n, x) => n + x[1], 0), before);
    if (want) assert.deepEqual(p.show('V1').map((x) => x[2]), want);
    else assert.deepEqual(p.show('V1'), [[0, 20, 0], [20, 30, 120], [50, 80, 20], [130, 20, 100], [150, 50, 150], [200, 100, 200]]);
    let end = 0;
    for (const [s, d] of p.show('V1')) { assert.equal(s, end); end = s + d; }
  }
  const p = setup(2);
  assert.throws(() => p.run(t.moveRange, { from: 0, to: 100 * F, at: 50 * F, trackIds: [] }), { reason: 'NOTHING' });
});

test('вид субтитров: null выключает подсветку, подложка без подложки остаётся', () => {
  const p = setup();
  p.run(t.addCaptionTrack, { language: 'ru', name: 'RU', style: { active: { color: '#ff0000', box: null, scale: 1 } }, cues: [] });
  const track = () => Object.values(p.seq().tracks).find((x) => x.kind === 'caption');
  assert.deepEqual([track().captions.active.color, track().captions.plate], ['#ff0000', null]);
  p.run(t.setCaptionTrack, { trackId: track().id, style: { active: null, margin: 20 } });
  assert.deepEqual(['active' in track().captions, track().captions.margin, track().captions.plate], [false, 20, null]);
});

test('время слов: правка, деление, склейка и вырезание помнят, что когда звучит', () => {
  const p = setup();
  const words = [[0, 10], [10, 20], [25, 35], [35, 50]].map((w) => w.map((x) => x * F));
  p.run(t.addCaptionTrack, { language: 'ru', name: 'RU', cues: [{ start: 0, end: 50 * F, text: 'раз два\nтри четыре', words, keys: [2] }, { start: 60 * F, end: 70 * F, text: 'пять', words: [[0, 5 * F]] }] });
  const caps = () => Object.values(p.seq().items).filter((i) => i.caption).sort((a, b) => a.start - b.start).map((i) => ({ at: i.start / F, len: i.duration / F, text: i.caption.content, words: i.caption.words?.map((w) => w.map((x) => x / F)), keys: i.caption.keys }));
  const first = () => Object.values(p.seq().items).filter((i) => i.caption).sort((a, b) => a.start - b.start)[0].id;
  p.run(t.editCaption, { itemId: first(), content: 'Раз, два и три четыре' });
  assert.deepEqual(caps()[0], { at: 0, len: 50, text: 'Раз, два и три четыре', words: [[0, 10], [10, 20], [20, 25], [25, 35], [35, 50]], keys: [3] });
  p.run(t.splitCaption, { itemId: first(), char: 'Раз, два и'.length });
  assert.deepEqual(caps().slice(0, 2), [{ at: 0, len: 25, text: 'Раз, два и', words: [[0, 10], [10, 20], [20, 25]], keys: undefined }, { at: 25, len: 25, text: 'три четыре', words: [[0, 10], [10, 25]], keys: [0] }]);
  p.run(t.mergeCaptions, { ids: Object.values(p.seq().items).filter((i) => i.caption && i.start < 60 * F).map((i) => i.id) });
  assert.deepEqual(caps()[0], { at: 0, len: 50, text: 'Раз, два и три четыре', words: [[0, 10], [10, 20], [20, 25], [25, 35], [35, 50]], keys: [3] });
  // Вырезали середину фразы и всю вторую реплику: слов без звука в субтитрах не остаётся.
  p.run(t.removeRanges, { ranges: [{ from: 9 * F, to: 26 * F }, { from: 60 * F, to: 66 * F }], trackIds: [p.by('A1')] });
  assert.deepEqual(caps().map((c) => [c.at, c.text]), [[0, 'Раз,'], [9, 'три четыре']]);
  assert.deepEqual(caps()[1].words, [[-1, 9], [9, 24]]);
  p.run(t.trimItems, { ids: [first()], edge: 'end', delta: -3 * F, ripple: false });
  assert.equal(caps()[0].text, 'Раз,', 'подрезка времени слов не выбрасывает');
});
