import type { Tex } from './effects/gpu';

/** Приборы (раздел 9.3): осциллограф, parade, вектороскоп, гистограмма. Считаются на GPU каждый кадр. */
export const SCOPES = ['waveform', 'rgb', 'yuv', 'parade', 'vector', 'histogram'] as const;
export type ScopeKind = (typeof SCOPES)[number];

const COLS = 512;
const ROWS = 256;
/** Точек кадра на прибор: сетка 640 на 360 одинаково быстра для любого размера. */
const [GX, GY] = [640, 360];

const COUNT = /* wgsl */ `
struct U { kind: u32, a: u32, b: u32, c: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> bins: array<atomic<u32>>;
fn enc(c: vec3f) -> vec3f { return select(1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
fn add(x: f32, y: f32, ch: u32) {
  let c = u32(clamp(x, 0.0, 0.99999) * ${COLS}.0); let r = u32(clamp(y, 0.0, 1.0) * ${ROWS - 1}.0 + 0.5);
  atomicAdd(&bins[(r * ${COLS}u + c) * 3u + ch], 1u);
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${GX}u || id.y >= ${GY}u) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(${GX}.0, ${GY}.0);
  let c = clamp(enc(textureSampleLevel(src, smp, uv, 0.0).rgb), vec3f(0.0), vec3f(1.0));
  let y = dot(c, vec3f(0.2126, 0.7152, 0.0722)); let cb = (c.b - y) / 1.8556; let cr = (c.r - y) / 1.5748;
  switch u.kind {
    case 0u: { for (var i = 0u; i < 3u; i++) { add(uv.x, y, i); } }
    case 1u: { for (var i = 0u; i < 3u; i++) { add(uv.x, c[i], i); } }
    case 2u: { add(uv.x, cr + 0.5, 0u); add(uv.x, y, 1u); add(uv.x, cb + 0.5, 2u); }
    case 3u: { for (var i = 0u; i < 3u; i++) { add((uv.x + f32(i)) / 3.0, c[i], i); } }
    // Квадрат посередине: ширина прибора вдвое больше высоты.
    case 4u: { for (var i = 0u; i < 3u; i++) { add(0.5 + cb * 0.5, cr + 0.5, i); } }
    default: { for (var i = 0u; i < 3u; i++) { atomicAdd(&bins[u32(c[i] * ${COLS - 1}.0 + 0.5) * 3u + i], 1u); } }
  }
}`;

const SHOW = /* wgsl */ `
struct U { kind: u32, a: u32, b: u32, c: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(3) var<storage, read> bins: array<u32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); var o: VOut; o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0); o.uv = q; return o; }
fn line(d: f32, w: f32) -> f32 { return 1.0 - smoothstep(0.0, w, abs(d)); }
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let bg = vec3f(0.055); let grid = vec3f(0.17); var o = bg; let px = fwidth(v.uv);
  if (u.kind == 5u) {
    let c = min(u32(v.uv.x * ${COLS}.0), ${COLS - 1}u); var k = vec3f(0.0);
    for (var i = 0u; i < 3u; i++) { let n = f32(bins[c * 3u + i]) / ${GX * GY}.0; k[i] = step(1.0 - v.uv.y, pow(n * 24.0, 0.45)); }
    o = max(o, grid * max(line(fract(v.uv.x * 4.0) - 0.5 + 0.5, px.x * 4.0), 0.0)); return vec4f(max(o, k * 0.75), 1.0);
  }
  let y = 1.0 - v.uv.y; let at = vec2u(min(u32(v.uv.x * ${COLS}.0), ${COLS - 1}u), min(u32(y * ${ROWS}.0), ${ROWS - 1}u));
  if (u.kind == 4u) {
    let q = vec2f((v.uv.x - 0.5) * 2.0, y - 0.5); let r = length(q);
    o = max(o, grid * max(line(r - 0.5, px.y * 1.5), max(line(q.x, px.x * 2.0), line(q.y, px.y))));
    // Линия кожи и квадраты цветов на 75%.
    let skin = normalize(vec2f(-0.545, 0.839)); if (dot(q, skin) > 0.0) { o = max(o, vec3f(0.35, 0.27, 0.2) * line(q.x * skin.y - q.y * skin.x, px.y * 1.5) * step(r, 0.5)); }
    for (var i = 1u; i < 7u; i++) { let c = vec3f(f32(i & 1u), f32((i >> 1u) & 1u), f32(i >> 2u)) * 0.75; let l = dot(c, vec3f(0.2126, 0.7152, 0.0722)); let m = vec2f((c.b - l) / 1.8556, (c.r - l) / 1.5748); let d = abs(q - m); let e = max(d.x, d.y); o = max(o, (c * 0.7 + 0.1) * line(e - 0.022, px.y * 1.5)); }
  } else { let g = y * 4.0; o = max(o, grid * line(g - round(g), px.y * 4.0)); if (u.kind == 3u) { let s = v.uv.x * 3.0; o = max(o, grid * line(s - round(s), px.x * 3.0)); } }
  let i = (at.y * ${COLS}u + at.x) * 3u; var n = vec3f(f32(bins[i]), f32(bins[i + 1u]), f32(bins[i + 2u]));
  n = 1.0 - exp(-n * select(0.35, 0.12, u.kind == 3u || u.kind == 4u));
  if (u.kind == 0u || u.kind == 4u) { n *= vec3f(0.75, 1.0, 0.8); }
  return vec4f(o + n * (1.0 - o), 1.0);
}`;

export class Scopes {
  kind: ScopeKind | null = 'waveform';
  private readonly context: GPUCanvasContext;
  private readonly count: GPUComputePipeline;
  private readonly show: GPURenderPipeline;
  private readonly bins: GPUBuffer;
  private readonly uniform: GPUBuffer;

  constructor(private readonly device: GPUDevice, canvas: OffscreenCanvas, format: GPUTextureFormat) {
    canvas.width = COLS * 2;
    canvas.height = COLS;
    this.context = canvas.getContext('webgpu') as GPUCanvasContext;
    this.context.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.count = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: COUNT }) } });
    const module = device.createShaderModule({ code: SHOW });
    this.show = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] } });
    this.bins = device.createBuffer({ size: COLS * ROWS * 3 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  draw(encoder: GPUCommandEncoder, comp: Tex, sampler: GPUSampler): void {
    if (!this.kind) return;
    this.device.queue.writeBuffer(this.uniform, 0, new Uint32Array([SCOPES.indexOf(this.kind), 0, 0, 0]));
    encoder.clearBuffer(this.bins);
    const u = { binding: 0, resource: { buffer: this.uniform } };
    const b = { binding: 3, resource: { buffer: this.bins } };
    const c = encoder.beginComputePass();
    c.setPipeline(this.count);
    c.setBindGroup(0, this.device.createBindGroup({ layout: this.count.getBindGroupLayout(0), entries: [u, { binding: 1, resource: sampler }, { binding: 2, resource: comp.view }, b] }));
    c.dispatchWorkgroups(Math.ceil(GX / 8), Math.ceil(GY / 8));
    c.end();
    const p = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    p.setPipeline(this.show);
    p.setBindGroup(0, this.device.createBindGroup({ layout: this.show.getBindGroupLayout(0), entries: [u, b] }));
    p.draw(3);
    p.end();
  }
}
