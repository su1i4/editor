/** Мелочи, которые нужны всем проходам: место под числа, запас текстур, кэш шейдеров. */
const ALIGN = 256;

/** Одна большая область чисел на кадр. Каждый проход берёт себе кусок. */
export class Uniforms {
  private data = new Float32Array((ALIGN / 4) * 128);
  private used = 0;
  buffer: GPUBuffer;
  constructor(private readonly device: GPUDevice) {
    this.buffer = this.make();
  }
  private make() {
    return this.device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  begin(): void {
    this.used = 0;
  }
  /** Возвращает кусок и сдвиг. Если места мало, область растёт на следующем кадре, а этот рисуется заново. */
  take(floats: number): { data: Float32Array; offset: number; size: number } {
    const n = Math.ceil((floats * 4) / ALIGN) * (ALIGN / 4);
    if (this.used + n > this.data.length) throw new Full();
    const from = this.used;
    this.used += n;
    const data = this.data.subarray(from, from + n);
    data.fill(0);
    return { data, offset: from * 4, size: Math.max(16, Math.ceil(floats / 4) * 16) };
  }
  grow(): void {
    this.buffer.destroy();
    this.data = new Float32Array(this.data.length * 2);
    this.buffer = this.make();
  }
  flush(): void {
    this.device.queue.writeBuffer(this.buffer, 0, this.data, 0, this.used);
  }
  destroy(): void {
    this.buffer.destroy();
  }
}
export class Full extends Error {}

export type Tex = { texture: GPUTexture; view: GPUTextureView; width: number; height: number };

/** Временные картинки между проходами. Свободная того же размера используется снова. */
export class TexturePool {
  private free: Tex[] = [];
  private busy = new Set<Tex>();
  private idle = new Map<Tex, number>();
  private frame = 0;
  constructor(private readonly device: GPUDevice) {}

  take(width: number, height: number): Tex {
    const at = this.free.findIndex((t) => t.width === width && t.height === height);
    const tex = at >= 0 ? this.free.splice(at, 1)[0]! : this.make(width, height);
    this.busy.add(tex);
    return tex;
  }
  private make(width: number, height: number): Tex {
    const texture = this.device.createTexture({
      size: [width, height], format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    return { texture, view: texture.createView(), width, height };
  }
  give(t: Tex): void {
    if (this.busy.delete(t)) this.free.push(t);
    this.idle.set(t, this.frame);
  }
  /** Конец кадра: всё свободно, а то, что не нужно секунду, удаляется. */
  end(): void {
    this.frame++;
    for (const t of [...this.busy]) this.give(t);
    this.free = this.free.filter((t) => {
      if (this.frame - this.idle.get(t)! < 60) return true;
      this.idle.delete(t);
      t.texture.destroy();
      return false;
    });
  }
  destroy(): void {
    for (const t of [...this.busy, ...this.free]) t.texture.destroy();
    this.busy.clear();
    this.free = [];
  }
}
