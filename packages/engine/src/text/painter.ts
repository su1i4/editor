import { poseAt, REST, type Anim, type AnimUnit, type Pose, type Tick } from '@editor/schema';
import type { Art, Layer } from '../scene';
import type { FontBook } from './fonts';
import { planArt, rasterArt, type Cell, type Plan, type Sheet } from './raster';

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
export type Matrix = [number, number, number, number, number, number];
export const times = (m: Matrix, k: Matrix): Matrix => [m[0] * k[0] + m[2] * k[1], m[1] * k[0] + m[3] * k[1], m[0] * k[2] + m[2] * k[3], m[1] * k[2] + m[3] * k[3], m[0] * k[4] + m[2] * k[5] + m[4], m[1] * k[4] + m[3] * k[5] + m[5]];

const FLOATS = 20;
const shader = /* wgsl */ `
struct In { @location(0) ab: vec4f, @location(1) ef: vec4f, @location(2) box: vec4f, @location(3) uv: vec4f, @location(4) cut: vec4f };
struct Out { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) uv: vec4f, @location(2) @interpolate(flat) cut: vec4f, @location(3) @interpolate(flat) k: vec2f };
@group(0) @binding(0) var smp: sampler;
@group(0) @binding(1) var sheet: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32, v: In) -> Out {
  // Размытие вылезает за свой прямоугольник, поэтому он чуть больше.
  let size = vec2f(textureDimensions(sheet)); let pad = v.ef.w * 2.0 / (v.uv.zw * size);
  let q = vec2f(f32(i & 1u), f32(i >> 1u)) * (1.0 + 2.0 * pad) - pad;
  let p = v.box.xy + q * v.box.zw;
  var o: Out;
  o.pos = vec4f(v.ab.xy * p.x + v.ab.zw * p.y + v.ef.xy, 0.0, 1.0);
  o.q = q; o.uv = v.uv; o.cut = v.cut; o.k = v.ef.zw; return o;
}
fn lin(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
fn pick(q: vec2f, uv: vec4f) -> vec4f {
  let inside = all(q >= vec2f(0.0)) && all(q <= vec2f(1.0));
  let raw = textureSampleLevel(sheet, smp, uv.xy + clamp(q, vec2f(0.0), vec2f(1.0)) * uv.zw, 0.0) * select(0.0, 1.0, inside);
  return vec4f(lin(clamp(raw.rgb / max(raw.a, 0.00001), vec3f(0.0), vec3f(1.0))) * raw.a, raw.a);
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
  var c: vec4f;
  // Край выреза сглажен на одну точку. Производные берём до ветвлений.
  let w = max(fwidth(v.q), vec2f(0.00001));
  if (v.k.y < 0.25) { c = pick(v.q, v.uv); } else {
    let r = v.k.y / (v.uv.zw * vec2f(textureDimensions(sheet))); var sum = 0.0; c = vec4f(0.0);
    for (var i = 0; i < 64; i++) {
      let d = sqrt((f32(i) + 0.5) / 64.0) * 2.0; let a = f32(i) * 2.39996; let g = exp(-d * d * 0.9);
      c += pick(v.q + vec2f(cos(a), sin(a)) * d * r, v.uv) * g; sum += g;
    }
    c /= sum;
  }
  let e = clamp((v.q - v.cut.xy) / w + 0.5, vec2f(0.0), vec2f(1.0)) * clamp((v.cut.zw - v.q) / w + 0.5, vec2f(0.0), vec2f(1.0));
  return c * e.x * e.y * v.k.x;
}`;

type Kept = { key: string; plan: Plan; unit: number; phase: { x: number; y: number }; px: number; sheetKey: string; sheet: Sheet | null; texture: GPUTexture | null; bind: GPUBindGroup | null; used: number };
const UNITS: AnimUnit[] = ['letter', 'word', 'line', 'block'];

/** Рисует титры и фигуры на видеокарте: буквы один раз попадают в лист, дальше каждый кадр двигает готовые картинки. */
export class ArtPainter {
  private readonly kept = new Map<string, Kept>();
  private readonly keys = new WeakMap<Art, string>();
  private pipeline: GPURenderPipeline | null = null;
  private warming: Promise<void> | undefined;
  private trash: GPUBuffer[] = [];
  private frame = 0;
  book: FontBook | null = null;
  constructor(private readonly device: GPUDevice, private readonly sampler: GPUSampler) {}

  /** Раскладка без картинки. unit: точек кадра в одном проценте высоты. */
  plan(layer: Layer, unit: number): Kept | null {
    const { art } = layer;
    if (!art || (art.text && !this.book)) return null;
    let key = this.keys.get(art);
    if (!key) this.keys.set(art, (key = JSON.stringify([art.text, art.shape, art.graphic.decor, art.graphic.plate, art.chip, !!art.spell, art.byWord, Object.values(art.graphic.anim).map((a) => a?.unit)])));
    const full = `${unit}/${art.text ? this.book!.version : 0}/${key}`;
    let k = this.kept.get(layer.id);
    if (k?.key !== full) {
      k?.texture?.destroy();
      k = { key: full, plan: planArt(art, this.book!, unit), unit, phase: { x: 0, y: 0 }, px: 0, sheetKey: '', sheet: null, texture: null, bind: null, used: 0 };
      this.kept.set(layer.id, k);
    }
    k.used = this.frame;
    return k;
  }

  /** Готовит лист нужной чёткости. */
  prepare(layer: Layer, unit: number, px: number, phase: { x: number; y: number }): Kept | null {
    const k = this.plan(layer, unit);
    if (!k) return null;
    const name = `${px}/${phase.x}/${phase.y}`;
    if (k.sheetKey === name) return k;
    k.texture?.destroy();
    Object.assign(k, { sheetKey: name, px, phase, sheet: rasterArt(layer.art!, k.plan, unit, px, phase), texture: null, bind: null });
    if (k.sheet) {
      const { width, height } = k.sheet.canvas;
      k.texture = this.device.createTexture({ size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
      const { data } = k.sheet.canvas.getContext('2d')!.getImageData(0, 0, width, height);
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3]!;
        if (a < 255) for (let c = 0; c < 3; c++) data[i + c] = (data[i + c]! * a) / 255;
      }
      this.device.queue.writeTexture({ texture: k.texture }, data, { bytesPerRow: width * 4 }, [width, height]);
      k.bind = this.device.createBindGroup({ layout: this.pipe().getBindGroupLayout(0), entries: [{ binding: 0, resource: this.sampler }, { binding: 1, resource: k.texture.createView() }] });
    }
    return k;
  }

  /** Собирает шейдер в фоне, пока титр не дошёл до экрана. */
  warm(): Promise<void> {
    // Раскладка у каждой сборки своя, поэтому готовую не подменяем.
    return (this.warming ??= this.pipeline ? Promise.resolve() : this.device.createRenderPipelineAsync(this.describe()).then((p) => { this.pipeline ??= p; }, () => {}));
  }
  private pipe(): GPURenderPipeline {
    return (this.pipeline ??= this.device.createRenderPipeline(this.describe()));
  }
  private describe(): GPURenderPipelineDescriptor {
    const module = this.device.createShaderModule({ code: shader });
    const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    return {
      layout: 'auto', primitive: { topology: 'triangle-strip' },
      vertex: { module, buffers: [{ arrayStride: FLOATS * 4, stepMode: 'instance', attributes: [0, 1, 2, 3, 4].map((shaderLocation) => ({ shaderLocation, offset: shaderLocation * 16, format: 'float32x4' as const })) }] },
      fragment: { module, targets: [{ format: 'rgba16float', blend: { color: over, alpha: over } }] },
    };
  }

  /** place: из точек кадра от середины блока в координаты прохода. */
  draw(pass: GPURenderPassEncoder, k: Kept, layer: Layer, t: Tick, place: Matrix, opacity: number): void {
    const spell = layer.art?.spell;
    const now = spell ? spokenAt(spell.words, t) : -1;
    this.lay(pass, k, layer, t, place, opacity, now < 0 ? null : (word) => k.plan.tokens![word] !== now);
    if (!spell || now < 0) return;
    // Та же раскладка в другом цвете: слово встаёт точно на своё место.
    const lit = this.prepare({ ...layer, id: `${layer.id}/lit`, art: spell.lit }, k.unit, k.px, k.phase);
    if (!lit) return;
    k.plan.tokens!.forEach((token, word) => {
      const box = k.plan.boxes.word[word];
      if (token !== now || !box) return;
      const [cx, cy, s] = [box.x + box.width / 2, box.y + box.height / 2, spell.scale];
      this.lay(pass, lit, { ...layer, art: spell.lit }, t, times(place, [s, 0, 0, s, cx - s * cx, cy - s * cy]), opacity, (w) => w === word);
    });
  }

  private lay(pass: GPURenderPassEncoder, k: Kept, layer: Layer, t: Tick, place: Matrix, opacity: number, only: ((word: number) => boolean) | null): void {
    if (!k.sheet || !k.bind) return;
    const { canvas, cells } = k.sheet;
    const data = new Float32Array(cells.length * FLOATS);
    let n = 0;
    const seen = new Map<string, ReturnType<typeof stand>>();
    for (const c of cells) {
      // Подложка всего титра ни к какому слову не относится: у неё word = -1.
      if (only && c.place.word >= 0 && !only(c.place.word)) continue;
      const name = UNITS.map((u) => c.place[u]).join();
      let s = seen.get(name);
      if (!s) seen.set(name, (s = stand(layer, k.plan, c, t)));
      const alpha = s.alpha * opacity;
      if (alpha <= 0.0005) continue;
      const [a, b, cc, d, e, f] = times(place, s.m);
      const rel = [(s.cut[0] - c.box.x) / c.box.width, (s.cut[1] - c.box.y) / c.box.height, (s.cut[2] - c.box.x) / c.box.width, (s.cut[3] - c.box.y) / c.box.height].map((v) => Math.min(9, Math.max(-9, v)));
      data.set([a, b, cc, d, e, f, alpha, s.blur * (c.w / c.box.width), c.box.x, c.box.y, c.box.width, c.box.height, c.u / canvas.width, c.v / canvas.height, c.w / canvas.width, c.h / canvas.height, ...rel], n++ * FLOATS);
    }
    if (!n) return;
    const buffer = this.device.createBuffer({ size: n * FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, data, 0, n * FLOATS);
    this.trash.push(buffer);
    pass.setPipeline(this.pipe());
    pass.setBindGroup(0, k.bind);
    pass.setVertexBuffer(0, buffer);
    pass.draw(4, n);
  }

  /** После отправки кадра: временное выбрасываем, давно не нужное тоже. */
  end(): void {
    this.frame++;
    for (const b of this.trash) b.destroy();
    this.trash = [];
    for (const [id, k] of this.kept) if (this.frame - k.used > 90) { k.texture?.destroy(); this.kept.delete(id); }
  }
  destroy(): void {
    this.end();
    for (const k of this.kept.values()) k.texture?.destroy();
    this.kept.clear();
  }
}

/** Номер слова, которое звучит. В короткой паузе горит прошлое слово, в длинной никакое. */
export function spokenAt(words: readonly (readonly [Tick, Tick])[], t: Tick): number {
  const i = words.findLastIndex(([from]) => from <= t);
  if (i < 0) return -1;
  const next = words[i + 1];
  return t < words[i]![1] || (next && next[0] - words[i]![1] < 120_000) ? i : -1;
}

const BOUND = 1e6;
/** Где часть стоит в этот момент: сначала движется буква, потом её слово, строка и весь блок. */
function stand(layer: Layer, plan: Plan, cell: Cell, t: Tick): { m: Matrix; alpha: number; blur: number; cut: [number, number, number, number] } {
  const { anim } = layer.art!.graphic;
  let m: Matrix = [1, 0, 0, 1, 0, 0];
  let [alpha, blur] = [1, 0];
  const cut: [number, number, number, number] = [-BOUND, -BOUND, BOUND, BOUND];
  // У подложки букв нет: она живёт по часам самой крупной части, которая ей подходит.
  const plate = cell.place.letter < 0;
  for (const unit of UNITS) {
    const only = (a: Anim | undefined) => {
      if (!a) return undefined;
      const own: AnimUnit = !plate || a.unit === 'block' || a.unit === 'line' ? a.unit : 'line';
      return own === unit ? { ...a, unit: own } : undefined;
    };
    const [i, o, l] = [only(anim.in), only(anim.out), only(anim.loop)];
    if (!i && !o && !l) continue;
    const at = Math.max(0, cell.place[unit]);
    const n = plate && unit === 'line' ? Math.max(1, plan.boxes.line.length) : plan.counts[unit];
    const place = { i: at, n };
    const pose: Pose = poseAt({ in: i, out: o, loop: l }, { block: place, line: place, word: place, letter: place }, t, layer.duration);
    if (pose === REST) continue;
    const box = plan.boxes[unit][at] ?? plan.boxes.block[0]!;
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
    const r = (pose.rotate * Math.PI) / 180;
    const [cos, sin, k] = [Math.cos(r), Math.sin(r), Math.tan((pose.skew * Math.PI) / 180)];
    const turn: Matrix = [cos * pose.sx, sin * pose.sx, (cos * -k - sin) * pose.sy, (sin * -k + cos) * pose.sy, cx + pose.x * box.em, cy + pose.y * box.em];
    m = times(times(turn, [1, 0, 0, 1, -cx, -cy]), m);
    alpha *= pose.alpha;
    blur = Math.max(blur, pose.blur * box.em * 0.5);
    const [x0, y0, x1, y1] = pose.clip;
    if (x0 > 0) cut[0] = Math.max(cut[0], box.x + x0 * box.width);
    if (y0 > 0) cut[1] = Math.max(cut[1], box.y + y0 * box.height);
    if (x1 < 1) cut[2] = Math.min(cut[2], box.x + x1 * box.width);
    if (y1 < 1) cut[3] = Math.min(cut[3], box.y + y1 * box.height);
  }
  return { m, alpha, blur, cut };
}
