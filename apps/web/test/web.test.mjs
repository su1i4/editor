import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ASSET_ERRORS, ERROR_CODES, EXPORT_ERRORS, EXPORT_FORMAT_KEYS, EXPORT_PRESET_KEYS, PRESET_KEYS, ROLES } from '@editor/schema';
import { safePath } from '../src/shared/lib/safe-path.mjs';

const load = (l) => JSON.parse(readFileSync(new URL(`../messages/${l}.json`, import.meta.url)));
const flat = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [[p + k, v]]));
const args = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

test('во всех языках одни и те же ключи и подстановки', () => {
  const ru = new Map(flat(load('ru')));
  for (const l of ['ky', 'en']) {
    const other = new Map(flat(load(l)));
    assert.deepEqual([...other.keys()].sort(), [...ru.keys()].sort(), l);
    for (const [k, v] of ru) assert.equal(args(other.get(k)), args(v), `${l}: ${k}`);
  }
});

test('у каждого кода ошибки, роли и пресета есть текст', () => {
  const ru = load('ru');
  for (const c of [...ERROR_CODES, 'NETWORK']) assert.ok(ru.errors[c], c);
  for (const e of ASSET_ERRORS) assert.ok(ru.media.error[e], e);
  for (const e of EXPORT_ERRORS) assert.ok(ru.export.errors[e], e);
  for (const f of EXPORT_FORMAT_KEYS) assert.ok(ru.export.formats[f], f);
  for (const p of EXPORT_PRESET_KEYS) assert.ok(ru.export.presets[p], p);
  for (const r of ROLES) assert.ok(ru.workspace.roles[r], r);
  for (const p of PRESET_KEYS) assert.ok(ru.projects.preset[p], p);
});

test('после входа нельзя увести на чужой сайт', () => {
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/\t/evil.example', '', null]) {
    assert.equal(safePath(bad), '/projects', String(bad));
  }
  assert.equal(safePath('/invite#abc'), '/invite#abc');
  assert.equal(safePath('/projects?workspace=1'), '/projects?workspace=1');
});

test('даты на трёх языках', async () => {
  const { formatAgo, formatDay } = await import('../src/shared/lib/dates.mjs');
  const now = new Date('2026-12-26T20:00:00Z');
  const ago = (m, l) => formatAgo(new Date(now - m * 60_000), now, l);
  assert.deepEqual([ago(-5, 'ky'), ago(3, 'ky'), ago(125, 'ky'), ago(3000, 'ky')], ['азыр эле', '3 мүнөт мурун', '2 саат мурун', '2 күн мурун']);
  assert.deepEqual([ago(0, 'ru'), ago(3, 'ru'), ago(3, 'en')], ['сейчас', '3 минуты назад', '3 minutes ago']);
  assert.equal(formatDay(now, 'ky'), '27-декабрь', 'день считается по времени Бишкека');
  assert.equal(formatDay(now, 'ru'), '27 декабря');
});

test('ввод таймкода', async () => {
  const { parseTimecode: p } = await import('../src/features/editor/timecode.mjs');
  assert.deepEqual([p('+15', 100, 25), p('-10', 100, 25), p('+2:00', 100, 25), p('1:02:03:04', 0, 25)], [115, 90, 150, (3723 * 25) + 4]);
  assert.deepEqual([p('230', 0, 25), p('15', 0, 25), p('+100', 0, 25), p('-9:00', 10, 25)], [80, 15, 25, 0]);
  assert.deepEqual([p('abc', 0, 25), p('', 0, 25), p('1:2:3:4:5', 0, 25), p('1::2', 0, 25)], [null, null, null, null]);
});

test('у каждой команды, причины отказа и клавиши есть текст', async () => {
  const { COMMANDS, REASONS } = await import('@editor/timeline');
  const { editor } = load('ru');
  for (const id of COMMANDS.keys()) assert.ok(editor.commands[id.split('.')[1]], id);
  for (const r of REASONS) assert.ok(editor.notice.reason[r], r);
  const { PROBLEM_KEYS } = await import('@editor/checks');
  for (const k of PROBLEM_KEYS) assert.ok(load('ru').export.checks[k], k);
  const { SPEECH_ERRORS, CONSENT_SCOPES, SPEECH_PROVIDERS } = await import('@editor/schema');
  const { speech, settings } = load('ru');
  for (const k of SPEECH_ERRORS) assert.ok(speech.errors[k], k);
  for (const k of CONSENT_SCOPES) assert.ok(speech.consent[k] && settings.consentScope[k], k);
  for (const k of SPEECH_PROVIDERS) assert.ok(speech.providers[k], k);
  const source = readFileSync(new URL('../src/features/editor/hotkeys.ts', import.meta.url), 'utf8');
  const ids = [...source.matchAll(/\{ id: '(\w+)', group/g)].map((m) => m[1]);
  assert.ok(ids.length > 45);
  for (const id of ids) assert.ok(editor.keys[id], id);
});

test('что экспортировать: метки, выделение, маркеры, пустые места', async () => {
  const { rangesOf, emptySpans } = await import('@editor/checks');
  const m = (at, kind = 'note', duration = 0) => ({ at, kind, duration, name: `m${at}` });
  const s = { end: 100, marks: { in: 20, out: null }, selected: [{ start: 60, duration: 10 }, { start: 30, duration: 10 }], markers: [m(50), m(10), m(200)] };
  const short = (k, x = s) => rangesOf(k, x).map((r) => `${r.from}-${r.to}${r.name}`);
  assert.deepEqual([short('all'), short('marks'), short('selection'), short('markers')], [['0-100'], ['20-100'], ['30-70'], ['10-50m10', '50-100m50']]);
  assert.deepEqual(short('markers', { ...s, markers: [m(0), m(30, 'chapter'), m(60, 'chapter', 20)] }), ['30-60m30', '60-80m60']);
  assert.deepEqual([short('all', { ...s, end: 0 }), short('selection', { ...s, selected: [] })], [[], []]);
  assert.deepEqual(emptySpans([{ start: 50, duration: 10 }, { start: 10, duration: 20 }, { start: 15, duration: 5 }], 0, 80), [{ from: 0, to: 10 }, { from: 30, to: 50 }, { from: 60, to: 80 }]);
  assert.deepEqual(emptySpans([{ start: 0, duration: 100 }], 20, 80), []);
});

test('у каждого эффекта, параметра и режима есть текст', async () => {
  const { BLEND_MODES, EASING_KEYS, EFFECT_GROUPS, EFFECTS, MASK_KINDS, MASK_PARAMS } = await import('@editor/schema');
  const { look } = load('ru');
  for (const g of EFFECT_GROUPS) assert.ok(look.groups[g], g);
  for (const [type, def] of Object.entries(EFFECTS)) {
    assert.ok(look.effects[type], type);
    for (const [k, p] of Object.entries(def.params)) {
      assert.ok(look.params[k], `${type}.${k}`);
      if (p.type === 'choice') for (const o of p.options) assert.ok(look.choices[o], `${type}.${k}.${o}`);
    }
  }
  const { COLOR_TAGS, SPEED_PRESET_KEYS, TRANSITION_GROUPS, TRANSITIONS } = await import('@editor/schema');
  for (const g of TRANSITION_GROUPS) assert.ok(look.crossGroups[g], g);
  for (const [type, def] of Object.entries(TRANSITIONS)) {
    assert.ok(look.transitions[type], type);
    for (const [k, p] of Object.entries(def.params)) {
      assert.ok(look.params[k], `${type}.${k}`);
      if (p.type === 'choice') for (const o of p.options) assert.ok(look.choices[o], `${type}.${k}.${o}`);
    }
  }
  for (const k of SPEED_PRESET_KEYS) assert.ok(look.speedPresets[k], k);
  for (const k of COLOR_TAGS) assert.ok(look.tags[k], k);
  const { CHANNEL_MODES, FADE_SHAPES, SOUND_EFFECTS, SOUND_GROUPS, SOUND_PRESET_KEYS } = await import('@editor/schema');
  for (const [type, def] of Object.entries(SOUND_EFFECTS)) {
    assert.ok(look.effects[type], type);
    for (const [k, p] of Object.entries(def.params)) {
      assert.ok(look.params[type === 'eq' ? k.slice(2) : k], `${type}.${k}`);
      if (p.type === 'choice') for (const o of p.options) assert.ok(look.choices[o], `${type}.${k}.${o}`);
    }
  }
  for (const k of SOUND_GROUPS) assert.ok(look.soundGroups[k], k);
  for (const k of SOUND_PRESET_KEYS) assert.ok(look.soundPresets[k], k);
  for (const k of FADE_SHAPES) assert.ok(look.fadeShapes[k], k);
  for (const k of CHANNEL_MODES) assert.ok(look.channelModes[k], k);
  for (const m of BLEND_MODES) assert.ok(look.blends[m], m);
  for (const e of EASING_KEYS) assert.ok(look.easings[e], e);
  for (const m of MASK_KINDS) {
    assert.ok(look.masks[m] && look.addMask[m], m);
    for (const k of Object.keys(MASK_PARAMS[m])) assert.ok(look.maskParams[k], k);
  }
});

test('каждый текст панелей, взятый по имени, есть в файле', () => {
  const { look, titles } = load('ru');
  const about = { 'inspector/style': titles, 'inspector/title': titles, 'titles/index': titles, 'captions/index': titles };
  for (const f of [...Object.keys(about), 'inspector/index', 'inspector/property', 'inspector/controls', 'inspector/time', 'inspector/transition', 'effects/index', 'side-panel/index', 'side-panel/loudness', 'inspector/sound', 'inspector/eq', 'timeline/meter']) {
    const source = readFileSync(new URL(`../src/widgets/${f}.tsx`, import.meta.url), 'utf8');
    for (const [, k] of source.matchAll(/\bt\('([\w.]+)'/g)) assert.equal(typeof k.split('.').reduce((o, x) => o?.[x], about[f] ?? look), 'string', `${f}: ${k}`);
  }
});

test('автоматический цвет: нейтральный кадр не трогает, оттенок и темноту исправляет', async () => {
  const { autoColor } = await import('../src/widgets/inspector/auto-color.mjs');
  const frame = (f) => { const a = new Uint8ClampedArray(4 * 4096); for (let i = 0; i < 4096; i++) { const v = (i % 256); a.set([...f(v), 255], i * 4); } return a; };
  const plain = autoColor(frame((v) => [v, v, v]));
  assert.ok(Math.abs(plain.temperature) < 2 && Math.abs(plain.tint) < 2 && Math.abs(plain.exposure) < 0.4, JSON.stringify(plain));
  const warm = autoColor(frame((v) => [v, v * 0.9, v * 0.7]));
  const cold = autoColor(frame((v) => [v * 0.7, v * 0.9, v]));
  assert.ok(warm.temperature < -15 && cold.temperature > 15, `${warm.temperature} ${cold.temperature}`);
  assert.ok(autoColor(frame((v) => [v * 0.8, v, v * 0.8])).tint > 5);
  assert.ok(autoColor(frame((v) => [v / 4, v / 4, v / 4])).exposure > 0.8);
  assert.deepEqual(autoColor(frame(() => [0, 0, 0])), { temperature: 0, tint: 0, exposure: 0, whites: 0, blacks: 0 }, 'чёрный кадр не трогаем');
});

test('у каждого пресета титров, оси и группы шрифтов есть текст', async () => {
  const S = await import('@editor/schema');
  const { titles } = load('ru');
  const has = (group, keys) => { for (const k of keys) assert.ok(titles[group][k], `${group}.${k}`); };
  has('presets', S.IN_PRESET_KEYS); has('loops', S.LOOP_PRESET_KEYS); has('units', S.ANIM_UNITS); has('orders', S.ANIM_ORDERS); has('easings', S.ANIM_EASINGS);
  has('kinds', S.SHAPE_KINDS); has('cases', S.TEXT_CASES); has('fontGroups', S.FONT_GROUPS);
  assert.ok(S.IN_PRESET_KEYS.length + S.LOOP_PRESET_KEYS.length >= 60, 'ТЗ просит не меньше 60 анимаций');
  const source = readFileSync(new URL('../src/widgets/titles/presets.ts', import.meta.url), 'utf8');
  const keys = [...source.matchAll(/^  (\w+): make\(/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 12);
  has('templates', keys); has('samples', keys);
  for (const [, id] of source.matchAll(/font: '(g:\w+)'/g)) assert.ok(S.familyOf(id), id);
});

test('согласование кадров: испорченный кадр возвращается к эталону (CC-18)', async () => {
  const { matchColor } = await import('../src/widgets/color/match-color.mjs');
  // Кадр: градиент, цветные поля и кожа.
  let seed = 5;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const want = [];
  for (let i = 0; i < 20_000; i++) {
    const k = rnd();
    if (k < 0.15) { const l = 0.75 + 0.35 * rnd(); want.push([214 * l, 164 * l, 138 * l]); } else if (k < 0.5) { const v = 255 * rnd(); want.push([v, v, v]); } else want.push([rnd() * 200, 40 + rnd() * 160, 60 + rnd() * 190]);
  }
  const data = (l) => Uint8ClampedArray.from(l.flatMap((c) => [...c, 255]));
  // Другая камера: холоднее, темнее, контраст ниже.
  const spoil = (v, k, g, lift) => 255 * Math.min(1, Math.max(0, lift + (k - lift) * (v / 255) ** g));
  const got = want.map(([r, g, b]) => [spoil(r, 0.8, 1.15, 0.05), spoil(g, 0.86, 1.1, 0.06), spoil(b, 0.98, 0.95, 0.1)]);
  const m = matchColor(data(got), data(want));
  const turn = (p) => { const [x, y] = [(p.x - 0.5) * 2, (0.5 - p.y) * 2]; return [x, -0.5 * x + 0.8660254 * y, -0.5 * x - 0.8660254 * y]; };
  const [s, mid, h] = [[m.shadows, m.shadowsLevel], [m.mids, m.midsLevel], [m.highlights, m.highlightsLevel]].map(([p, l]) => turn(p).map((v) => v + l / 100));
  const fix = (c) => { const o = c.map((v, i) => Math.max(0, (v / 255 + 0.3 * s[i] * (1 - v / 255)) * (1 + 0.6 * h[i])) ** (2 ** -mid[i])); const y = 0.2126 * o[0] + 0.7152 * o[1] + 0.0722 * o[2]; return o.map((v) => 255 * Math.min(1, Math.max(0, y + (v - y) * (1 + m.saturation / 100)))); };
  const error = (l) => l.reduce((a, c, i) => a + Math.abs(c[0] - want[i][0]) + Math.abs(c[1] - want[i][1]) + Math.abs(c[2] - want[i][2]), 0) / l.length / 3;
  const [before, after] = [error(got), error(got.map(fix))];
  assert.ok(after < 4 && after < before / 4, `было ${before.toFixed(1)}, стало ${after.toFixed(1)}`);
  const same = matchColor(data(want), data(want));
  assert.ok(Math.abs(same.shadowsLevel) < 1 && Math.abs(same.midsLevel) < 1 && Math.abs(same.highlightsLevel) < 1 && same.saturation === 0, 'одинаковые кадры трогать незачем');
});

test('привязка к точкам: сдвиг, поворот с масштабом, порядок углов', async () => {
  const { follow, unwrap, clockwise } = await import('../src/features/editor/attach.mjs');
  assert.deepEqual(follow([{ x: 10, y: 10 }], [{ x: 30, y: 5 }], { x: 100, y: 50 }), { x: 120, y: 45, zoom: 1, turn: 0 });
  // Отрезок повернулся на четверть и стал вдвое длиннее.
  const r = follow([{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 5, y: 5 }, { x: 5, y: 25 }], { x: 10, y: 10 });
  for (const [k, v] of Object.entries({ x: -15, y: 25, zoom: 2, turn: 90 })) assert.ok(Math.abs(r[k] - v) < 1e-9, k);
  assert.deepEqual(unwrap([170, 179, -179, -170, 175]), [170, 179, 181, 190, 175]);
  const quad = [{ x: 1, y: 1 }, { x: 9, y: 2 }, { x: 8, y: 9 }, { x: 0, y: 8 }];
  assert.deepEqual(clockwise([quad[2], quad[0], quad[3], quad[1]]), quad);
});
