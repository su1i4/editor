import { at, call, draw, effect, H, mean, picture, W, type Art, type LayerIn } from './bench.js';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { defaultCaptionStyle, defaultGraphic, defaultShape, defaultText, IN_PRESET_KEYS, LOOP_PRESET_KEYS, loopAnim, presetAnim, solid, type CaptionStyle, type Graphic, type InPresetKey, type LoopPresetKey, type ShapeKind, type TextBlock, type TextStyle } from '@editor/schema';

const golos = readFileSync(new URL('../../../../packages/storage/fonts/GolosText.ttf', import.meta.url)).toString('base64');
const BLUE = picture(W, H, () => [30, 60, 120]);
const words = (content: string, style: Partial<TextStyle> = {}, more: Partial<TextBlock> = {}) => { const t = defaultText(content, more); return { ...t, style: { ...t.style, size: 14, ...style } }; };
const title = (text: TextBlock, graphic: Partial<Graphic> = {}, more: Partial<LayerIn> = {}): LayerIn => ({ look: { kind: 'graphic' }, art: { text, graphic: defaultGraphic(graphic) }, ...more });
const base: LayerIn = { look: {}, picture: BLUE };
const shot = async (l: LayerIn | LayerIn[], tick = 80_000) => { await call('open', { width: W, height: H, alpha: false, copy: false }); await call('font', 'g:golostext/0', golos); return draw([base, ...[l].flat()], tick); };
const isBright = (c: number[]) => c[0]! > 200;
/** Прямоугольник, где картинка светлая. */
const bounds = (b: Buffer, hit = isBright) => {
  let [x0, y0, x1, y1, n] = [W, H, -1, -1, 0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (hit(at(b, x, y))) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); n++; }
  return { x0, x1, y0, y1, n };
};
const sheet: Record<string, string> = {};
const keep = (name: string, b: Buffer) => { sheet[name] = b.toString('base64'); if (process.env.SHEET) writeFileSync(process.env.SHEET, JSON.stringify({ W, H, sheet })); return b; };

test('титр стоит посередине, русские и кыргызские буквы на месте', { timeout: 60_000 }, async () => {
  const b = bounds(keep('текст', await shot(title(words('Өмүр жолу\nКаңтар')))));
  assert.ok(Math.abs((b.x0 + b.x1) / 2 - W / 2) < 4, JSON.stringify(b));
  assert.ok(Math.abs((b.y0 + b.y1) / 2 - H / 2) < 12 && b.n > 1500, JSON.stringify(b));
  const left = bounds(await shot(title(words('Раз\nДва три четыре', {}, { align: 'left' }))));
  assert.ok(left.x1 - left.x0 > 200);
  // Перенос по ширине и межбуквенный интервал.
  const narrow = bounds(keep('перенос', await shot(title(words('Длинная строка переносится сама', { size: 9 }, { width: 70, align: 'justify' })))));
  assert.ok(narrow.x1 - narrow.x0 <= 70 * 2.7 + 2 && narrow.y1 - narrow.y0 > 60, JSON.stringify(narrow));
  const [tight, wide] = [bounds(await shot(title(words('Шаг')))), bounds(await shot(title(words('Шаг', { tracking: 300 }))))];
  assert.ok(wide.x1 - wide.x0 > tight.x1 - tight.x0 + 15);
  const upper = bounds(await shot(title(words('шаг', { case: 'upper', weight: 900 }))));
  assert.ok(upper.y1 - upper.y0 < 14 * 2.7 * 0.8 && upper.n > tight.n);
});

test('куски со своим цветом, градиент, обводки, тени, подложка, вырез', { timeout: 60_000 }, async () => {
  const two = keep('куски', await shot(title({ ...words('Раз два'), runs: [{ to: 3, style: { fill: solid('#ff2020'), size: 20 } }] })));
  assert.ok(bounds(two, (c) => c[0]! > 200 && c[1]! < 80).n > 200 && bounds(two, (c) => c[1]! > 200).n > 200);
  const grad = keep('градиент', await shot(title(words('ЖЖЖЖ', { size: 25, fill: { type: 'linear', angle: 0, stops: [{ at: 0, color: '#ff0000' }, { at: 1, color: '#00ff00' }] } }))));
  const red = bounds(grad, (c) => c[0]! > 180 && c[1]! < 120 && c[2]! < 40);
  const green = bounds(grad, (c) => c[1]! > 180 && c[0]! < 120 && c[2]! < 40);
  assert.ok(red.n > 100 && green.n > 100 && red.x1 < green.x0 + 20, JSON.stringify([red, green]));
  const decor = keep('обводки и тень', await shot(title(words('Ого', { size: 30 }), { decor: [
    { type: 'stroke', width: 1, paint: solid('#000000'), opacity: 1 }, { type: 'stroke', width: 1.5, paint: solid('#ff8800'), opacity: 1 },
    { type: 'shadow', color: '#00ffff', opacity: 1, distance: 6, angle: 45, blur: 0, spread: 0 },
  ] })));
  for (const [name, f] of Object.entries({ заливка: isBright, обводка: (c: number[]) => c[0]! > 240 && c[1]! > 120 && c[1]! < 150 && c[2]! < 20, тень: (c: number[]) => c[0]! < 20 && c[1]! > 240 && c[2]! > 240 })) assert.ok(bounds(decor, f).n > 150, name);
  const plate = keep('подложка', await shot(title(words('Две строки\nтут'), { plate: { paint: solid('#101010'), opacity: 1, padX: 3, padY: 1, radius: 2, mode: 'lines' } })));
  assert.ok(bounds(plate, (c) => c[0]! < 25 && c[2]! < 25).n > 3000);
  const cut = keep('вырез', await shot(title(words('ВИД', { size: 50, weight: 900 }), { knockout: true })));
  assert.deepEqual(at(cut, 2, 2), [0, 0, 0]);
  assert.ok(bounds(cut, (c) => Math.abs(c[2]! - 120) < 3 && Math.abs(c[0]! - 30) < 3).n > 5000);
});

test('фигуры: каждая рисуется, у стрелки есть наконечник, у контура ручки', { timeout: 60_000 }, async () => {
  for (const kind of ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow'] as ShapeKind[]) {
    const b = bounds(keep(kind, await shot({ look: { kind: 'graphic' }, art: { shape: defaultShape(kind), graphic: defaultGraphic() } })), (c) => c[0]! > 200 && c[2]! < 100);
    assert.ok(b.n > 200, `${kind}: ${b.n}`);
    if (kind === 'rectangle') assert.ok(Math.abs(b.x1 - b.x0 - 80) < 2 && Math.abs(b.y1 - b.y0 - 53) < 2, JSON.stringify(b));
    if (kind === 'arrow') assert.ok(b.y1 - b.y0 > 8);
  }
  const path = { ...defaultShape('path'), closed: true, fill: solid('#ffffff'), nodes: [{ x: -20, y: 0, out: { x: 0, y: -30 } }, { x: 20, y: 0, in: { x: 0, y: -30 } }] , line: null };
  assert.ok(bounds(keep('контур', await shot({ look: { kind: 'graphic' }, art: { shape: { ...path, nodes: [...path.nodes, { x: 0, y: 10 }] }, graphic: defaultGraphic() } }))).n > 2000);
});

test('каждая анимация: в середине картинка другая, а после появления точно та же', { timeout: 280_000 }, async () => {
  const text = words('Анимация\nдвух строк', { size: 12 });
  const duration = 2_400_000;
  const decor: Graphic['decor'] = [{ type: 'stroke', width: 0.6, paint: solid('#000000'), opacity: 1 }];
  const still = await shot(title(text, { decor }, { duration }), 1_200_000);
  await call('open', { width: W, height: H, alpha: false, copy: false });
  await call('font', 'g:golostext/0', golos);
  for (const p of IN_PRESET_KEYS) {
    const a = presetAnim(p as InPresetKey);
    const l = title(text, { decor, anim: { in: a, out: a } }, { duration });
    const start = await draw([base, l], Math.round(a.duration * 0.3));
    keep(p, await draw([base, l], Math.round(a.duration * 0.55)));
    assert.ok(mean(start, still) > 0.3, `${p}: начало не отличается`);
    assert.ok(mean(await draw([base, l], 1_200_000), still) < 0.35, `${p}: середина не на месте`);
    assert.ok(mean(await draw([base, l], duration - Math.round(a.duration * 0.3)), start) < 0.3, `${p}: уход не зеркален`);
  }
  for (const p of LOOP_PRESET_KEYS) {
    const a = loopAnim(p as LoopPresetKey);
    const l = title(text, { decor, anim: { loop: a } }, { duration });
    const shots: Buffer[] = [];
    for (const k of [0.1, 0.3, 0.6]) shots.push(await draw([base, l], Math.round(a.duration * k)));
    keep(p, shots[1]!);
    assert.ok(shots.some((s) => mean(s, still) > 0.15), `${p}: ничего не движется`);
    assert.ok(mean(shots[1]!, await draw([base, l], Math.round(a.duration * 1.3))) < 0.05, `${p}: оборот не замыкается`);
  }
});

test('титр как обычный клип: движение, эффекты, маски, переход, субтитры не ложатся друг на друга', { timeout: 60_000 }, async () => {
  const t = title(words('Титр'));
  const moved = bounds(await shot({ ...t, look: { kind: 'graphic', motion: { x: { value: 0.25 }, scaleX: { value: 0.5 }, scaleY: { value: 0.5 } } } }));
  const full = bounds(await shot(t));
  assert.ok(Math.abs((moved.x0 + moved.x1) / 2 - W / 4) < 3 && Math.abs((moved.x1 - moved.x0) * 2 - (full.x1 - full.x0)) < 5, JSON.stringify([moved, full]));
  // Через эффекты титр идёт другой дорогой, но без самих эффектов обязан выглядеть так же.
  const same = await shot({ ...t, look: { kind: 'graphic', effects: [effect('basic')] } });
  assert.ok(mean(same, await shot(t)) < 0.4, `две дороги расходятся: ${mean(same, await shot(t))}`);
  const blurred = keep('размытие', await shot({ ...t, look: { kind: 'graphic', effects: [effect('gaussian', { radius: 4 })] } }));
  assert.ok(bounds(blurred).n < full.n);
  const half = await shot({ ...t, look: { kind: 'graphic', opacity: { value: 0.5 } } });
  assert.equal(bounds(half, (c) => c[0]! > 220).n, 0);
  const cap = (s: string): LayerIn => ({ look: { kind: 'graphic' }, art: { text: words(s, { size: 8 }), graphic: defaultGraphic(), dock: { side: 'bottom', margin: 5 } } satisfies Art });
  const one = bounds(await shot(cap('Первая')));
  const both = bounds(keep('два языка', await shot([cap('Первая'), cap('Биринчи')])));
  assert.ok(one.y1 < H - 10 && one.y0 > H * 0.75 && both.y0 < one.y0 - 15, JSON.stringify([one, both]));
});

test('слово, которое звучит, меняет цвет, растёт и встаёт на плашку, соседи стоят на месте', { timeout: 60_000 }, async () => {
  const seq = { width: W, height: H };
  const style = { ...defaultCaptionStyle(), dock: 'center' as const, style: { ...defaultCaptionStyle().style, size: 13 }, decor: [], width: 90 };
  // «Кое-что» может порваться на две строки, счёт слов от этого не сбивается.
  const words: [number, number][] = [[0, 100_000], [100_000, 200_000], [200_000, 300_000], [500_000, 600_000]];
  const say = (more: Partial<CaptionStyle>, own: object = {}): LayerIn => ({ look: { kind: 'graphic' }, duration: 700_000, caption: [{ content: 'раз два-двадва три\nчетыре', language: 'ru', words, ...own }, { ...style, ...more }, seq] });
  const red = (c: number[]) => c[0]! > 180 && c[1]! < 70 && c[2]! < 70;
  const active = { color: '#ff2020', box: null, scale: 1 };
  const plain = await shot(say({}), 50_000);
  const all = bounds(plain);
  const seen: ReturnType<typeof bounds>[] = [];
  for (const [i, tick] of [50_000, 150_000, 250_000, 550_000].entries()) {
    const b = keep(`караоке ${i}`, await shot(say({ active }), tick));
    const r = bounds(b, red);
    seen.push(r);
    assert.ok(r.n > 60, `слово ${i}: ${r.n}`);
    const both = bounds(b, (c) => isBright(c) || red(c));
    assert.ok(Math.abs(both.x0 - all.x0) <= 1 && Math.abs(both.x1 - all.x1) <= 1 && Math.abs(both.y1 - all.y1) <= 1, 'раскладка не прыгает');
  }
  assert.ok(seen[0]!.x1 < seen[1]!.x1 && seen[3]!.y0 > seen[0]!.y1, JSON.stringify(seen));
  // В длинной паузе не горит ничего, до первого слова тоже.
  assert.equal(bounds(await shot(say({ active }), 400_000), red).n, 0);
  const big = bounds(await shot(say({ active: { ...active, scale: 1.3 } }), 50_000), red);
  assert.ok((big.x1 - big.x0) / (seen[0]!.x1 - seen[0]!.x0) > 1.2);
  const chip = keep('плашка', await shot(say({ active: { color: '#ffffff', box: '#ff2020', scale: 1 } }), 50_000));
  assert.ok(bounds(chip, red).n > seen[0]!.n * 1.3);
  // Текст поправили, а время слов осталось старым: подсветки нет, но субтитр на месте.
  assert.equal(bounds(await shot(say({ active }, { content: 'другой текст' }), 50_000), red).n, 0);
  const marked = keep('ключевое слово', await shot(say({ keywords: { color: '#ff2020', weight: 900 } }, { keys: [3] }), 50_000));
  assert.ok(bounds(marked, red).n > 60 && bounds(marked, red).y0 > seen[0]!.y1);
  const voice = await shot(say({ speakers: { 'Айбек': '#ff2020' } }, { speaker: 'Айбек' }), 50_000);
  assert.ok(bounds(voice, red).n > 400 && bounds(voice, (c) => c[1]! > 200).n === 0);
});
