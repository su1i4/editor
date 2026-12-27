import { at, call, dir, draw, effect, H, look, mean, picture, W, type LayerIn, type Picture } from './bench.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BLEND_MODES, colorFix, EFFECT_TYPES, EFFECTS, parseCube, TRANSITIONS, VIDEO_TRANSITIONS, type EffectType, type Item, type Mask } from '@editor/schema';

/** Похоже на снимок: небо, лицо, зелёный задник, яркое солнце, мелкие линии. */
const scenePicture = (width: number, height: number) => picture(width, height, (px, py) => {
  const [x, y] = [px / width, py / height];
  const ball = Math.hypot((x - 0.35) * 16 / 9, y - 0.5);
  if (ball < 0.22) { const k = 1 - ball * 2.4; return [225 * k + 20, 160 * k + 20, 125 * k + 20]; }
  if (Math.hypot((x - 0.8) * 16 / 9, y - 0.22) < 0.09) return [255, 250, 225];
  if (x > 0.6 && y > 0.45) return Math.floor(x * 40) % 2 ? [20, 170, 70] : [15, 145, 60];
  if (y > 0.8) return Math.floor(x * 60) % 2 ? [235, 235, 235] : [25, 25, 30];
  return [70 + 60 * x, 110 + 60 * y, 190 - 60 * y];
});

test('каждый эффект рисуется, меняет картинку и повторяется точь-в-точь', { timeout: 280_000 }, async () => {
  const pic = scenePicture(W, H);
  const old = scenePicture(W, H);
  const past = Object.fromEntries([8000, 16000, 24000, 32000, 40000, 48000, 56000, 64000].map((d, i) => [80_000 - d, picture(W, H, (x, y) => { const b = Buffer.from(old.data, 'base64'); const o = (y * W + Math.min(W - 1, x + (i + 1) * 12)) * 4; return [b[o]!, b[o + 1]!, b[o + 2]!]; })]));
  const plain = await draw([{ look: {}, picture: pic }]);
  assert.ok(mean(plain, Buffer.from(pic.data, 'base64')) < 0.6, 'без эффектов картинка та же');
  const person = picture(W, H, (x, y) => { const v = Math.hypot(x - W / 2, y - H / 2) < 90 ? 255 : 0; return [v, v, v]; });
  // У этих начальные значения ничего не меняют.
  const neutral = new Set<EffectType>(['basic', 'curves', 'lut', 'cornerPin', 'deinterlace']);
  const outside = new Set<EffectType>(['shadow', 'stroke', 'reflection', 'round']);
  const params: Partial<Record<EffectType, object>> = { replaceColor: { from: '#5080b0' }, keepColor: { color: '#14aa46' }, displace: { speed: 2 }, timer: { format: 'tenths' },
    // Сами по себе эти трое картинку не меняют: крутим им по ручке.
    wheels: { midsLevel: 30 }, hslCurves: { satSat: [{ x: 0, y: 0.8 }, { x: 1, y: 0.8 }] }, secondary: { hueWidth: 360, satLow: 0, exposure: 1 } };
  const problems: string[] = [];
  const ok = (v: boolean, m: string) => { if (!v) problems.push(m); };
  const sheet: [string, Buffer][] = [['исходник', plain]];
  for (const type of EFFECT_TYPES) {
    const motion = outside.has(type) ? { scaleX: { value: 0.6 }, scaleY: { value: 0.6 }, y: { value: 0.4 } } : {};
    const base = outside.has(type) ? await draw([{ look: { motion }, picture: pic }]) : plain;
    const layer = { look: { motion, effects: [effect(type, params[type] as never)] }, picture: pic, past: EFFECTS[type].history ? past : {}, ...(type === 'removeBackground' ? { silhouette: person } : {}) };
    const a = await draw([layer]);
    const diff = mean(a, base);
    if (neutral.has(type)) ok(diff < 0.6, `${type}: ${diff}`);
    else ok(diff > 0.1, `${type} ничего не сделал: ${diff}`);
    ok(a.equals(await draw([layer])), `${type} не повторяется`);
    const off = await draw([{ ...layer, look: { ...layer.look, effects: [effect(type, {}, { amount: { value: 0 } })] } }]);
    ok(mean(off, base) < 0.6, `${type} с силой 0`);
    if (EFFECTS[type].animated) {
      const moved = [];
      for (const tick of [96_000, 108_000, 160_000, 200_000]) moved.push(mean(a, await draw([layer], tick)));
      ok(Math.max(...moved) > 0.05, `${type} должен двигаться`);
    }
    sheet.push([type, a]);
  }
  if (process.env.SHEET) writeFileSync(process.env.SHEET, JSON.stringify(sheet.map(([n, b]) => [n, b.toString('base64')])));
  assert.deepEqual(problems, []);
});

test('эффект выглядит одинаково в разном разрешении', { timeout: 120_000 }, async () => {
  const pic = scenePicture(960, 540);
  // Зерно, тонкие линии и случайный рисунок по точкам от размера зависят по своей природе.
  const skip = new Set<EffectType>(['lut', 'removeBackground', 'particles', 'denoise', 'deinterlace', 'deband', 'deflicker', 'sharpen', 'zoomBlur', 'rays', 'lens', 'halftone', 'crt', 'edges', 'emboss', 'sketch', 'dust', 'vhs', 'glitch', 'mosaic', 'grain', 'motionBlur', 'echo', 'trail', 'afterimage']);
  const small = new Map<EffectType, Buffer>();
  const problems: string[] = [];
  for (const type of EFFECT_TYPES) if (!skip.has(type)) small.set(type, await draw([{ look: { effects: [effect(type)] }, picture: pic }]));
  await call('open', { width: 960, height: 540, alpha: false, copy: false });
  for (const [type, a] of small) {
    const big = await draw([{ look: { effects: [effect(type)] }, picture: pic }], 80_000, [960, 540]);
    const half = Buffer.alloc(a.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) {
      const o = (y * 2 * 960 + x * 2) * 4 + c;
      half[(y * W + x) * 4 + c] = (big[o]! + big[o + 4]! + big[o + 3840]! + big[o + 3844]!) / 4;
    }
    if (mean(a, half) >= 4) problems.push(`${type}: ${mean(a, half).toFixed(2)}`);
  }
  assert.deepEqual(problems, []);
});

test('режимы наложения совпадают с формулами', { timeout: 60_000 }, async () => {
  const levels = [0, 51, 128, 204, 255];
  const colors = levels.flatMap((r) => levels.flatMap((g) => [0, 128, 255].map((b) => [r, g, b])));
  const n = colors.length;
  // Каждая клетка 6 на 3 точки: фон по строкам, слой по столбцам.
  const back = picture(W, H, (x, y) => colors[Math.min(n - 1, Math.floor(y / 3))]!);
  const top = picture(W, H, (x) => colors[Math.min(n - 1, Math.floor(x / 6))]!);
  const L = (c: number[]) => 0.3 * c[0]! + 0.59 * c[1]! + 0.11 * c[2]!;
  const clip = (c: number[]) => { const l = L(c), lo = Math.min(...c), hi = Math.max(...c); let o = c; if (lo < 0) o = o.map((v) => l + ((v - l) * l) / (l - lo)); if (hi > 1) o = o.map((v) => l + ((v - l) * (1 - l)) / (hi - l)); return o; };
  const setL = (c: number[], l: number) => clip(c.map((v) => v + l - L(c)));
  const S = (c: number[]) => Math.max(...c) - Math.min(...c);
  const setS = (c: number[], s: number) => (S(c) ? c.map((v) => ((v - Math.min(...c)) * s) / S(c)) : [0, 0, 0]);
  const burn = (b: number, s: number) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s));
  const dodge = (b: number, s: number) => (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s)));
  const hard = (b: number, s: number) => (s <= 0.5 ? b * 2 * s : 1 - (1 - b) * (2 - 2 * s));
  const soft = (b: number, s: number) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b));
  const per = (f: (b: number, s: number) => number) => (b: number[], s: number[]) => b.map((v, i) => f(v, s[i]!));
  const ref: Record<string, (b: number[], s: number[]) => number[]> = {
    normal: (_, s) => s, darken: per(Math.min), multiply: per((b, s) => b * s), 'color-burn': per(burn), 'linear-burn': per((b, s) => Math.max(0, b + s - 1)), 'darker-color': (b, s) => (L(s) < L(b) ? s : b),
    lighten: per(Math.max), screen: per((b, s) => b + s - b * s), 'color-dodge': per(dodge), 'linear-dodge': per((b, s) => Math.min(1, b + s)), 'lighter-color': (b, s) => (L(s) > L(b) ? s : b),
    overlay: per((b, s) => hard(s, b)), 'soft-light': per(soft), 'hard-light': per(hard), 'vivid-light': per((b, s) => (s <= 0.5 ? burn(b, 2 * s) : dodge(b, 2 * s - 1))), 'linear-light': per((b, s) => Math.min(1, Math.max(0, b + 2 * s - 1))),
    'pin-light': per((b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1))), 'hard-mix': per((b, s) => (b + s >= 1 ? 1 : 0)),
    difference: per((b, s) => Math.abs(b - s)), exclusion: per((b, s) => b + s - 2 * b * s), subtract: per((b, s) => Math.max(0, b - s)), divide: per((b, s) => (s <= 0 ? 1 : Math.min(1, b / s))),
    hue: (b, s) => setL(setS(s, S(b)), L(b)), saturation: (b, s) => setL(setS(b, S(s)), L(b)), color: (b, s) => setL(s, L(b)), luminosity: (b, s) => setL(b, L(s)),
  };
  // На самой границе ветвления ошибка округления в 1/255 меняет ответ целиком.
  const edgy = (m: string, b: number[], s: number[]) => (m === 'hard-mix' && b.some((v, i) => Math.abs(v + s[i]! - 1) < 0.01)) || (/er-color/.test(m) && Math.abs(L(b) - L(s)) < 0.01);
  for (const mode of BLEND_MODES) {
    const out = await draw([{ look: {}, picture: back }, { look: { blend: mode }, picture: top }]);
    if (mode === 'dissolve') { assert.ok(mean(out, Buffer.from(top.data, 'base64')) < 0.6); continue; }
    let worst = [0, ''] as [number, string];
    colors.forEach((b, j) => colors.forEach((s, i) => {
      const [cb, cs] = [b.map((v) => v / 255), s.map((v) => v / 255)];
      if (edgy(mode, cb, cs)) return;
      const want = ref[mode]!(cb, cs).map((v) => v * 255);
      const d = Math.max(...at(out, i * 6 + 3, j * 3 + 1).map((v, k) => Math.abs(v - want[k]!)));
      if (d > worst[0]) worst = [d, `фон ${b} слой ${s} вышло ${at(out, i * 6 + 3, j * 3 + 1)} ждали ${want.map(Math.round)}`];
    }));
    assert.ok(worst[0] <= 2.01, `${mode}: ${worst.join(' ')}`);
  }
  const noisy = await draw([{ look: {}, picture: picture(W, H, () => [0, 0, 0]) }, { look: { blend: 'dissolve', opacity: { value: 0.3 } }, picture: picture(W, H, () => [255, 255, 255]) }]);
  let white = 0;
  for (let i = 0; i < noisy.length; i += 4) { assert.ok(noisy[i] === 0 || noisy[i] === 255); white += noisy[i]! / 255; }
  assert.ok(Math.abs(white / (W * H) - 0.3) < 0.01);
});

test('LUT 33³ совпадает с FFmpeg в пределах 1/255, одномерная тоже', { timeout: 60_000 }, async () => {
  const n = 33;
  const bend = (r: number, g: number, b: number) => [r ** 0.8 * 0.9 + b * 0.1, Math.min(1, g * (0.7 + 0.3 * r)), 0.5 + 0.5 * Math.sin((b * 2 - 1) * 1.4 + r * 0.3) / Math.sin(1.7)];
  const rows: string[] = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(bend(r / 32, g / 32, b / 32).map((v) => Math.min(1, Math.max(0, v)).toFixed(6)).join(' '));
  const cubes = { a: `LUT_3D_SIZE ${n}\n${rows.join('\n')}\n`, b: `LUT_1D_SIZE 5000\n${Array.from({ length: 5000 }, (_, i) => { const x = i / 4999; return `${x ** 2} ${x ** 0.8} ${1 - x}`; }).join('\n')}\n` };
  const pic = picture(W, H, (x, y) => [(x * 7 + y * 3) % 256, (y * 5 + x) % 256, (x * y) % 256]);
  writeFileSync(path.join(dir, 'in.rgb'), Buffer.from(pic.data, 'base64'));
  for (const [id, text] of Object.entries(cubes)) {
    const lut = parseCube(text);
    await call('lut', id, { ...lut, data: [...lut.data] });
    const mine = await draw([{ look: { effects: [effect('lut', { lut: id })] }, picture: pic }]);
    let theirs: Buffer;
    if (id === 'a') {
      writeFileSync(path.join(dir, 'a.cube'), text);
      theirs = execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', path.join(dir, 'in.rgb'), '-vf', `format=gbrpf32le,lut3d=${path.join(dir, 'a.cube')}:interp=tetrahedral,format=rgba`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
    } else theirs = Buffer.from(Buffer.from(pic.data, 'base64').map((v, i) => [(v / 255) ** 2, (v / 255) ** 0.8, 1 - v / 255, 1][i % 4]! * 255 + 0.5));
    let worst = 0;
    for (let i = 0; i < mine.length; i++) if (i % 4 < 3) worst = Math.max(worst, Math.abs(mine[i]! - theirs[i]!));
    assert.ok(worst <= 1, `${id}: ${worst}`);
  }
});

test('движение, кадрирование, fit, ключи', { timeout: 60_000 }, async () => {
  const red = picture(200, 100, (x) => (x < 100 ? [255, 0, 0] : [0, 0, 255]));
  const v = (value: number) => ({ value });
  const is = async (motion: Partial<Item['motion']>, points: [number, number, 'r' | 'b' | '-'][], tick = 0) => {
    const out = await draw([{ look: { motion }, picture: red }], tick);
    for (const [x, y, want] of points) { const [r, , b] = at(out, x, y); assert.equal(r! > 128 ? 'r' : b! > 128 ? 'b' : '-', want, `${JSON.stringify(motion)} в ${x},${y}`); }
  };
  // 200×100 вписан в 480×270: 480×240, поля по 15.
  await is({}, [[5, 20, 'r'], [470, 20, 'b'], [5, 8, '-'], [235, 135, 'r'], [245, 135, 'b']]);
  await is({ fit: 'fill' }, [[5, 5, 'r'], [470, 265, 'b']]);
  await is({ fit: 'stretch' }, [[5, 5, 'r'], [470, 265, 'b']]);
  await is({ scaleX: v(0.5), scaleY: v(0.5) }, [[125, 135, 'r'], [115, 135, '-'], [355, 135, 'b'], [240, 70, '-']]);
  await is({ scaleX: v(0.5), scaleY: v(0.5), rotation: v(90) }, [[240, 20, 'r'], [240, 250, 'b'], [170, 135, '-'], [185, 100, 'r']]);
  await is({ scaleX: v(0.5), scaleY: v(0.5), anchorX: v(0), anchorY: v(0), x: v(0), y: v(0) }, [[5, 5, 'r'], [235, 115, 'b'], [245, 60, '-'], [100, 125, '-']]);
  await is({ crop: { left: v(0.25), right: v(0), top: v(0.5), bottom: v(0), feather: v(0) } }, [[100, 200, '-'], [130, 200, 'r'], [130, 100, '-'], [470, 200, 'b']]);
  await is({ x: { value: 0, keys: [{ t: 0, v: 0.5, interp: 'linear' }, { t: 80_000, v: 1.5, interp: 'linear' }] } }, [[235, 135, '-'], [250, 135, 'r']], 40_000);
});

test('маски: клип, один эффект, порядок, поворот; слой коррекции; полупрозрачная картинка', { timeout: 60_000 }, async () => {
  const mask = (kind: Mask['kind'], p: Record<string, number>, more: Partial<Mask> = {}): Mask => ({ id: `m${JSON.stringify(p)}${more.mode ?? ''}`, kind, mode: 'add', inverted: false, opacity: { value: 1 }, feather: { value: 0 }, expansion: { value: 0 }, params: Object.fromEntries(Object.entries({ x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0, radius: 0, ...p }).map(([k, x]) => [k, { value: x }])), ...more });
  const white = picture(160, 90, () => [255, 255, 255]);
  const row = async (l: LayerIn[], pts: [number, number][]) => { const o = await draw(l); return pts.map(([x, y]) => at(o, x, y)[0]! > 128 ? 1 : 0).join(''); };
  const pts: [number, number][] = [[240, 135], [130, 135], [110, 135], [130, 75], [240, 60]];
  assert.equal(await row([{ look: { masks: [mask('rectangle', {})] }, picture: white }], pts), '11010');
  assert.equal(await row([{ look: { masks: [mask('ellipse', {})] }, picture: white }], pts), '11000');
  assert.equal(await row([{ look: { masks: [mask('ellipse', {}, { inverted: true })] }, picture: white }], pts), '00111');
  assert.equal(await row([{ look: { masks: [mask('rectangle', {}), mask('ellipse', { width: 0.2, height: 0.2 }, { mode: 'subtract' })] }, picture: white }], pts), '01010');
  assert.equal(await row([{ look: { masks: [mask('linear', {})] }, picture: white }], [[240, 130], [240, 140]]), '10');
  assert.equal(await row([{ look: { masks: [mask('rectangle', { width: 0.6, height: 0.1, rotation: 90 })] }, picture: white }], [[240, 20], [240, 250], [300, 135]]), '110');
  // Маска эффекта едет вместе с клипом, даже если эффект рисуется уже в кадре.
  const m = mask('rectangle', { x: 0.25, width: 0.5, height: 1 });
  assert.equal(await row([{ look: { effects: [effect('invert', {}, { maskIds: [m.id] })], masks: [m] }, picture: white }], [[100, 135], [380, 135]]), '01');
  const st = mask('rectangle', { x: 0, width: 1, height: 3 });
  assert.equal(await row([{ look: { motion: { scaleX: { value: 0.5 }, scaleY: { value: 0.5 } }, effects: [effect('stroke', { width: 5 }, { maskIds: [st.id] })], masks: [st] }, picture: picture(160, 90, () => [0, 0, 0]) }], [[115, 135], [365, 135]]), '10');
  // Слой коррекции красит всё, что ниже, и слушается своей прозрачности.
  const adj = await draw([{ look: {}, picture: white }, { look: { kind: 'adjustment', effects: [effect('invert')], opacity: { value: 0.5 } } }]);
  assert.ok(Math.abs(at(adj, 100, 100)[0]! - 188) <= 2, `${at(adj, 100, 100)}`);
  // Половина красного на чёрном в линейном свете: 188. Оба пути чтения кадра одинаковы.
  for (const copy of [false, true]) {
    await call('open', { width: W, height: H, alpha: false, copy });
    const half = at(await draw([{ look: {}, picture: picture(16, 9, () => [255, 100, 0, 128]) }]), 200, 100);
    assert.ok(Math.abs(half[0]! - 188) <= 3 && Math.abs(half[1]! - 72) <= 3, `copy ${copy}: ${half}`);
  }
});

test('хромакей: фон уходит, лицо цело, ореола нет', { timeout: 60_000 }, async () => {
  const pic = picture(W, H, (x) => { const k = Math.min(1, Math.max(0, (x - 200) / 40)); const g = [0, 177, 64]; const f = [220, 165, 135]; return g.map((v, i) => v + (f[i]! - v) * k); });
  const out = await draw([{ look: {}, picture: picture(W, H, () => [40, 40, 200]) }, { look: { effects: [effect('chromaKey')] }, picture: pic }]);
  assert.ok(at(out, 100, 100).every((v, i) => Math.abs(v - [40, 40, 200][i]!) <= 2), `фон ${at(out, 100, 100)}`);
  assert.ok(at(out, 400, 100).every((v, i) => Math.abs(v - [220, 165, 135][i]!) <= 8), `лицо ${at(out, 400, 100)}`);
  for (let x = 200; x < 240; x += 4) { const [r, g, b] = at(out, x, 100); assert.ok(g! <= Math.max(r!, b!) + 10, `зелень на краю ${x}: ${[r, g, b]}`); }
});

// ---------- переходы, смешивание кадров, цветовая метка ----------

async function crossing(type: string, p: number, sides: LayerIn[], params: Record<string, unknown> = {}, map?: Picture): Promise<Buffer> {
  const def = TRANSITIONS[type as keyof typeof TRANSITIONS];
  const all = Object.fromEntries(Object.entries(def.params).map(([k, d]) => [k, { value: params[k] ?? d.value }]));
  const duration = 24_000_000;
  // Кадр в движке берут по его середине, здесь момент задаём точно.
  const cross = { type, start: 0, duration, seed: 7, params: all };
  return Buffer.from(await call<string>('draw', { width: W, height: H, tick: Math.max(0, Math.round(p * duration) - 4000), cross, map, layers: sides.map((l) => ({ ...l, look: look(l.look) })) }), 'base64');
}

test('каждый переход начинается с первой картинки, кончается второй и повторяется точь-в-точь', { timeout: 280_000 }, async () => {
  const a = scenePicture(W, H);
  const b = picture(W, H, (x, y) => [200 - y / 2, 60 + 80 * ((x >> 5) + (y >> 5) & 1), 40 + x / 4]);
  const [A, B] = [await draw([{ look: {}, picture: a }]), await draw([{ look: {}, picture: b }])];
  const sides: LayerIn[] = [{ look: {}, role: 'out', picture: a }, { look: {}, role: 'in', picture: b }];
  const problems: string[] = [];
  const sheet: [string, Buffer][] = [];
  for (const type of VIDEO_TRANSITIONS) {
    const [start, end, half] = [await crossing(type, 0, sides), await crossing(type, 1, sides), await crossing(type, 0.5, sides)];
    if (mean(start, A) > 0.7) problems.push(`${type}: в начале не первая картинка, ${mean(start, A)}`);
    if (mean(end, B) > 0.7) problems.push(`${type}: в конце не вторая картинка, ${mean(end, B)}`);
    if (mean(half, A) < 3 || mean(half, B) < 3) problems.push(`${type}: посередине ничего не происходит`);
    if (!half.equals(await crossing(type, 0.5, [...sides].reverse()))) problems.push(`${type}: зависит от порядка слоёв или не повторяется`);
    // С одной стороны пусто: картинка уходит в чёрное.
    const gone = await crossing(type, 1, sides.slice(0, 1));
    if (gone.some((v, i) => i % 4 !== 3 && v > 3) && type !== 'dipWhite') problems.push(`${type}: без второй картинки не пусто`);
    for (const p of [0.3, 0.5, 0.7]) sheet.push([`${type} ${p}`, p === 0.5 ? half : await crossing(type, p, sides)]);
  }
  if (process.env.SHEET) writeFileSync(process.env.SHEET, JSON.stringify(sheet.map(([n, x]) => [n, x.toString('base64')])));
  assert.deepEqual(problems, []);
});

test('шторка по своей картинке, направление, обычное растворение по формуле', { timeout: 60_000 }, async () => {
  const flat = (r: number, g: number, b: number) => picture(W, H, () => [r, g, b]);
  const sides: LayerIn[] = [{ look: {}, role: 'out', picture: flat(200, 0, 0) }, { look: {}, role: 'in', picture: flat(0, 0, 200) }];
  const map = picture(64, 36, (x) => [x < 32 ? 0 : 255, x < 32 ? 0 : 255, x < 32 ? 0 : 255]);
  const m = await crossing('gradient', 0.5, sides, { pattern: 'image', softness: 0 }, map);
  assert.deepEqual([at(m, 60, 130), at(m, 420, 130)], [[0, 0, 200], [200, 0, 0]], 'тёмное меняется первым');
  const right = await crossing('push', 0.5, sides, { side: 'right' });
  assert.deepEqual([at(right, 60, 130), at(right, 420, 130)], [[0, 0, 200], [200, 0, 0]]);
  at(await crossing('cross', 0.25, sides), 200, 100).forEach((v, i) => assert.ok(Math.abs(v - [150, 0, 50][i]!) <= 1, String(v)));
  const lin = (x: number) => ((x / 255 + 0.055) / 1.055) ** 2.4;
  const enc = (x: number) => 255 * (1.055 * x ** (1 / 2.4) - 0.055);
  assert.ok(Math.abs(at(await crossing('film', 0.25, sides), 200, 100)[0]! - enc(lin(200) * 0.75)) <= 1);
});

test('смесь соседних кадров и поправка цветовой метки', { timeout: 60_000 }, async () => {
  const flat = (v: number[]) => picture(W, H, () => v);
  const lin = (x: number) => ((x / 255 + 0.055) / 1.055) ** 2.4;
  const enc = (x: number) => 255 * (1.055 * x ** (1 / 2.4) - 0.055);
  const [x] = at(await draw([{ look: {}, picture: flat([200, 200, 200]), next: { picture: flat([50, 50, 50]), weight: 0.3 } }]), 100, 100);
  assert.ok(Math.abs(x! - enc(lin(200) * 0.7 + lin(50) * 0.3)) <= 1, String(x));
  // FFmpeg читает одни и те же YUV как 709 и как 601. Поправка должна превратить первое во второе.
  const src = path.join(dir, 'tag.yuv');
  const bars = [[81, 90, 200], [145, 54, 60], [60, 220, 110], [180, 128, 128]];
  writeFileSync(src, Buffer.concat([0, 1, 2].map((c) => Buffer.from(bars.flatMap((b) => Array(64).fill(b[c]!))))));
  const rgb = (m: string) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv444p', '-s', '16x16', '-i', src, '-vf', `scale=in_color_matrix=${m}:in_range=tv:flags=accurate_rnd+full_chroma_int,format=rgb24`, '-f', 'rawvideo', '-']);
  const [hd, sd] = [rgb('bt709'), rgb('bt601')];
  const fix = colorFix({ width: 1920, height: 1080 } as never, 'bt601')!;
  for (let i = 0; i < 4; i++) {
    const px = [...hd.subarray(i * 64 * 3, i * 64 * 3 + 3)];
    // Канал, который упёрся в край ещё в файле, назад не восстановить.
    if (px.some((v) => v < 2 || v > 253)) continue;
    const got = at(await draw([{ look: {}, picture: flat(px), fix }]), 100, 100);
    got.forEach((v, c) => assert.ok(Math.abs(v - sd[i * 64 * 3 + c]!) <= 2, `${i}: ${got} и ${[...sd.subarray(i * 192, i * 192 + 3)]}`));
  }
});
