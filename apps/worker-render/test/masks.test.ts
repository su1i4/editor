import { at, draw, effect, H, picture, W, type LayerIn } from './bench.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mask, PathNode } from '@editor/schema';

const mask = (kind: Mask['kind'], params: Record<string, unknown>, more: Partial<Mask> = {}): Mask =>
  ({ id: `m${JSON.stringify(params).length}${more.mode ?? ''}`, kind, mode: 'add', inverted: false, opacity: { value: 1 }, feather: { value: 0 }, expansion: { value: 0 }, params: Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }])), ...more });
const white = picture(160, 90, () => [255, 255, 255]);
const gray = (f: (x: number, y: number) => number) => picture(W, H, (x, y) => { const v = f(x, y); return [v, v, v]; });
const row = async (layers: LayerIn[], points: [number, number][], tick?: number) => { const o = await draw(layers, tick); return points.map(([x, y]) => (at(o, x, y)[0]! > 128 ? 1 : 0)).join(''); };
const cut = (...masks: Mask[]): LayerIn[] => [{ look: { masks }, picture: white }];
/** Доля закрашенного кадра. */
const area = async (layers: LayerIn[]) => { const o = await draw(layers); let s = 0; for (let i = 0; i < o.length; i += 4) s += o[i]! > 128 ? 1 : 0; return s / (W * H); };

test('перо: прямые, дуги, вогнутый контур, самопересечение, инверсия, расширение', { timeout: 60_000 }, async () => {
  // Галочка: выемка сверху пустая.
  const notch: PathNode[] = [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.6 }, { x: 0.8, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.2, y: 0.8 }];
  const points: [number, number][] = [[110, 100], [240, 100], [370, 100], [240, 200], [40, 135]];
  assert.equal(await row(cut(mask('path', { path: notch })), points), '10110');
  assert.equal(await row(cut(mask('path', { path: [...notch].reverse() })), points), '10110', 'обход в другую сторону');
  assert.equal(await row(cut(mask('path', { path: notch }, { inverted: true })), points), '01001');
  // Круг из четырёх дуг: площадь почти как у настоящего.
  const k = 0.5523 * 0.3;
  const a = H / W;
  const circle: PathNode[] = [[0, -1], [1, 0], [0, 1], [-1, 0]].map(([x, y]) => ({ x: 0.5 + x! * 0.3 * a, y: 0.5 + y! * 0.3, in: { x: y! * k * a, y: -x! * k }, out: { x: -y! * k * a, y: x! * k } }));
  const ideal = (Math.PI * (0.3 * H) ** 2) / (W * H);
  const got = await area(cut(mask('path', { path: circle })));
  assert.ok(Math.abs(got - ideal) < ideal * 0.01, `круг ${got} вместо ${ideal}`);
  const wide = await area(cut(mask('path', { path: circle }, { expansion: { value: 0.05 } })));
  assert.ok(Math.abs(wide - (Math.PI * (0.35 * H) ** 2) / (W * H)) < ideal * 0.02, `шире ${wide}`);
  // Восьмёрка закрашена целиком: перекрученный контур не должен давать дыр.
  const eight: PathNode[] = [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.8, y: 0.2 }, { x: 0.2, y: 0.8 }];
  assert.equal(await row(cut(mask('path', { path: eight })), [[110, 135], [370, 135], [240, 60]]), '110');
  // Две маски пера и фигура вместе: у каждой своя строка таблицы.
  assert.equal(await row(cut(mask('path', { path: notch }), mask('rectangle', { x: 0.5, y: 0.7, width: 0.2, height: 0.2, rotation: 0, radius: 0 }, { mode: 'subtract' }), mask('path', { path: eight.map((q) => ({ x: q.x * 0.2, y: q.y * 0.2 })) })), [[110, 100], [240, 190], [30, 27], [160, 200]]), '1011');
});

test('контур с ключами перетекает, маска едет за трекингом', { timeout: 60_000 }, async () => {
  const box = (x: number): PathNode[] => [{ x, y: 0.3 }, { x: x + 0.2, y: 0.3 }, { x: x + 0.2, y: 0.7 }, { x, y: 0.7 }];
  const moving = mask('path', {});
  moving.params.path = { value: box(0), keys: [{ t: 0, v: box(0), interp: 'linear' }, { t: 160_000, v: box(0.8), interp: 'linear' }] };
  assert.equal(await row(cut(moving), [[50, 135], [240, 135], [440, 135]], 80_000), '010');
  // Трекинг: рамка середины уехала вправо вниз и повернулась на четверть.
  const quad = [0.8, 0.3, 0.8, 0.9, 0.6, 0.9, 0.6, 0.3];
  const tracked = mask('rectangle', { x: 0.25, y: 0.25, width: 0.4, height: 0.1, rotation: 0, radius: 0 }, { track: { mode: 'perspective', box: [0.05, 0.15, 0.45, 0.35], quad: { value: quad } } });
  assert.equal(await row(cut(tracked), [[120, 67], [336, 162], [336, 100], [336, 230], [300, 162], [372, 162]]), '011100');
  // Перспектива: дальний край уже ближнего.
  const road = mask('rectangle', { x: 0.5, y: 0.5, width: 1, height: 1, rotation: 0, radius: 0 }, { track: { mode: 'perspective', box: [0, 0, 1, 1], quad: { value: [0.4, 0.1, 0.6, 0.1, 0.9, 0.9, 0.1, 0.9] } } });
  assert.equal(await row(cut(road), [[240, 40], [150, 40], [150, 220], [60, 220], [330, 40]]), '10100');
});

test('больше восьми масок на одном эффекте: каждому лицу своя', { timeout: 60_000 }, async () => {
  const faces = Array.from({ length: 20 }, (_, i) => ({ ...mask('ellipse', { x: 0.05 + (i % 10) * 0.1, y: i < 10 ? 0.3 : 0.7, width: 0.05, height: 0.1, rotation: 0 }), id: `f${i}` }));
  const all = [{ look: { effects: [effect('invert', {}, { maskIds: faces.map((f) => f.id) })], masks: faces }, picture: white }];
  assert.equal(await row(all, faces.map((f) => [Math.round((f.params.x!.value as number) * W), Math.round((f.params.y!.value as number) * H)])), '0'.repeat(20));
  assert.equal(await row(all, [[240, 135], [48, 80]]), '11');
});

test('форма с другой дорожки: прозрачность, яркость, инверсия, скрытая дорожка', { timeout: 60_000 }, async () => {
  const red = picture(W, H, () => [255, 0, 0]);
  const blue = picture(W, H, () => [0, 0, 255]);
  const window = picture(W, H, (x) => [255, 255, 255, x > 240 ? 255 : 0]);
  const half = gray((x) => (x > 240 ? 255 : 0));
  const by = (more: object): LayerIn['look'] => ({ matte: { lane: 2, by: 'alpha', inverted: false, ...more } });
  const sides = async (l: LayerIn[]) => { const o = await draw(l); return [at(o, 100, 135), at(o, 380, 135)].map((c) => (c[0]! > 200 ? 'r' : c[2]! > 200 ? 'b' : c[1]! > 200 ? 'w' : '-')).join(''); };
  assert.equal(await sides([{ look: {}, picture: blue }, { look: by({}), picture: red }, { look: {}, picture: window }]), 'br');
  assert.equal(await sides([{ look: {}, picture: blue }, { look: by({ inverted: true }), picture: red }, { look: {}, picture: window }]), 'rb');
  assert.equal(await sides([{ look: {}, picture: blue }, { look: by({ by: 'luma' }), picture: red }, { look: {}, picture: half, veiled: true }]), 'br');
  assert.equal(await sides([{ look: {}, picture: blue }, { look: by({ by: 'luma' }), picture: red }, { look: { motion: { scaleX: { value: 0.001 } } }, picture: half }]), 'bb', 'пустая форма прячет клип');
  // Скрытая дорожка без формы не видна.
  assert.equal(await sides([{ look: {}, picture: blue }, { look: {}, picture: red, veiled: true }]), 'bb');
  // Слой коррекции тоже слушается формы.
  assert.equal(await sides([{ look: {}, picture: red }, { look: { kind: 'adjustment', effects: [effect('invert')], ...by({}) } }, { look: {}, picture: window }]), 'rb');
  // Половина яркости: клип наполовину прозрачный.
  const soft = at(await draw([{ look: {}, picture: picture(W, H, () => [0, 0, 0]) }, { look: by({ by: 'luma' }), picture: red }, { look: {}, picture: gray(() => 128) }]), 240, 135)[0]!;
  assert.ok(Math.abs(soft - 188) <= 3, `половина яркости ${soft}`);
  // По кругу не зацикливается.
  await draw([{ look: { matte: { lane: 1, by: 'alpha', inverted: false } }, picture: red }, { look: { matte: { lane: 0, by: 'alpha', inverted: false } }, picture: blue }]);
});

test('удаление фона: силуэт режет, край чистится от старого фона', { timeout: 60_000 }, async () => {
  // Человек справа, слева зелёная стена, между ними мягкий край в 20 точек.
  const k = (x: number) => Math.min(1, Math.max(0, (x - 230) / 20));
  const shot = picture(W, H, (x) => [0, 200, 0].map((v, i) => v + ([220, 160, 130][i]! - v) * k(x)));
  const silhouette = gray((x) => 255 * k(x));
  const layer = (p: Record<string, unknown>): LayerIn[] => [{ look: {}, picture: picture(W, H, () => [30, 30, 30]) }, { look: { effects: [effect('removeBackground', p)] }, picture: shot, silhouette }];
  const dirty = await draw(layer({ clean: 0 }));
  const clean = await draw(layer({ clean: 100 }));
  assert.ok(at(clean, 100, 135).every((v) => Math.abs(v - 30) <= 2), `фон ${at(clean, 100, 135)}`);
  assert.ok(at(clean, 400, 135).every((v, i) => Math.abs(v - [220, 160, 130][i]!) <= 3), `человек ${at(clean, 400, 135)}`);
  const green = (b: Buffer) => { let s = 0; for (let x = 231; x < 250; x++) { const [r, g, bl] = at(b, x, 135); s += Math.max(0, g! - (r! + bl!) / 2); } return s; };
  assert.ok(green(clean) < green(dirty) * 0.4, `зелень на краю ${green(dirty)} стала ${green(clean)}`);
  const tight = await draw(layer({ shift: -100 }));
  const loose = await draw(layer({ shift: 100 }));
  assert.ok(at(tight, 240, 135)[0]! < at(loose, 240, 135)[0]! - 20, 'сдвиг края');
  const view = await draw(layer({ show: true }));
  assert.ok(at(view, 100, 135)[0]! < 5 && at(view, 400, 135)[0]! > 250, 'вид матте');
});
