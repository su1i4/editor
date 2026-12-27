import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as s from '../dist/index.js';

test('SRT и VTT: туда, обратно и грязные файлы', () => {
  const cues = [{ start: 240_000, end: 480_240, text: 'Салам & <бул>\nэки сап' }, { start: 864_000_000 * 1.5, end: 864_000_000 * 1.5 + 240, text: 'Ж', speaker: 'Айгүл' }];
  assert.deepEqual(s.parseCaptions(s.formatVtt(cues)), cues);
  assert.deepEqual(s.parseCaptions(s.formatSrt(cues)).map((c) => c.start), cues.map((c) => c.start));
  const dirty = '\ufeff1\r\n00:00:01,5 --> 00:00:02,000\r\n<i>Бир</i>\r\n\r\nэки\r\n\r\n\r\n3\r\n00:00:03,000 --> 00:00:04,000\r\n{\\an8}Үч\r\n00:00:09,000 --> 00:00:08,000\r\nплохая\r\n';
  assert.deepEqual(s.parseCaptions(dirty).map((c) => [c.start / 240, c.text]), [[1500, 'Бир\nэки'], [3000, 'Үч']]);
  assert.deepEqual(s.parseCaptions('WEBVTT\n\nNOTE x\n\nid\n01:02.003 --> 01:03.000 align:start\n<v Асан>A &amp; B</v>\n')[0], { start: 62_003 * 240, end: 63_000 * 240, text: 'A & B', speaker: 'Асан' });
  assert.deepEqual(s.parseCaptions('не субтитры'), []);
});

test('анимация: не меньше 60 пресетов, в покое ничего не сдвинуто, очередь и повтор', () => {
  assert.ok(s.IN_PRESET_KEYS.length + s.LOOP_PRESET_KEYS.length >= 60);
  const place = (i, n) => ({ block: { i: 0, n: 1 }, line: { i: 0, n: 1 }, word: { i, n }, letter: { i, n } });
  const all = 960_000;
  for (const k of s.IN_PRESET_KEYS) {
    const a = s.presetAnim(k);
    for (const anim of [{ in: a }, { out: a }]) for (const i of [0, 3, 7]) {
      assert.deepEqual(s.poseAt(anim, place(i, 8), all / 2, all), s.REST, k);
      const edge = s.poseAt(anim, place(i, 8), anim.in ? 0 : all, all);
      assert.ok(edge.alpha === 0 || edge.clip[2] - edge.clip[0] < 0.01 || edge.clip[3] - edge.clip[1] < 0.01, `${k}: на краю не видно`);
    }
  }
  for (const k of s.LOOP_PRESET_KEYS) {
    const a = s.loopAnim(k);
    const [x, y] = [0, a.duration].map((t) => s.poseAt({ loop: a }, place(2, 8), t, all));
    for (const p of ['x', 'y', 'sx', 'sy', 'rotate', 'alpha']) assert.ok(Math.abs(x[p] - y[p]) < 1e-6, `${k}: повтор без скачка`);
  }
  const type = s.presetAnim('typewriter');
  const seen = (t) => Array.from({ length: 10 }, (_, i) => s.poseAt({ in: type }, place(i, 10), t, all).alpha).filter((v) => v === 1).length;
  assert.deepEqual([0, 0.25, 0.5, 1].map((x) => seen(x * type.duration)), [0, 3, 5, 10]);
  assert.equal(s.progress({ ...type, order: 'backward' }, 9, 10, type.duration / 10), 1);
});

test('шрифт: ближайший файл, пределы осей, запасной для неизвестного', () => {
  assert.equal(s.pickFont('g:inter', { weight: 5000, italic: false }).axes.wght, 900);
  const sp = s.pickFont('g:spectral', { weight: 610, italic: true });
  assert.deepEqual([s.catalogFile(sp.key).weight, s.catalogFile(sp.key).italic], [600, true]);
  assert.ok(s.pickFont('g:lobster', { weight: 400, italic: true }).slant);
  assert.equal(s.pickFont('g:nothing', { weight: 400, italic: false }).key, 'g:golostext/0');
  assert.deepEqual(s.fontKeys(s.defaultText('а😀')).sort(), ['g:golostext/0', 'g:notoemoji/0']);
  assert.equal(s.catalogFile('g:inter/99'), null);
});
