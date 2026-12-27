/** Собирает анимированный WebP из отдельных кадров, которые сжал браузер. */
export class WebpAnimation {
  private frames: { chunks: Uint8Array<ArrayBuffer>; ms: number }[] = [];
  private bytes = 0;
  constructor(private readonly width: number, private readonly height: number, private readonly loop: boolean, private readonly alpha: boolean) {}

  add(file: Uint8Array<ArrayBuffer>, ms: number): void {
    const text = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
    if (text(0) !== 'RIFF' || text(8) !== 'WEBP') throw new Error('Браузер не умеет сохранять WebP');
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let at = 12; at + 8 <= file.length; ) {
      const size = view.getUint32(at + 4, true);
      const end = at + 8 + size + (size & 1);
      // В кадр анимации идут только прозрачность и сама картинка.
      if (['ALPH', 'VP8 ', 'VP8L'].includes(text(at))) parts.push(file.slice(at, end));
      at = end;
    }
    const chunks = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      chunks.set(p, at);
      at += p.length;
    }
    this.frames.push({ chunks, ms });
    this.bytes += chunks.length;
  }

  finish(): Blob {
    const out: BlobPart[] = [];
    const chunk = (name: string, body: Uint8Array<ArrayBuffer>, tail = 0) => {
      const head = new Uint8Array(8);
      head.set([...name].map((c) => c.charCodeAt(0)));
      new DataView(head.buffer).setUint32(4, body.length + tail, true);
      out.push(head, body);
    };
    const u24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
    const size = 4 + 18 + 14 + this.frames.length * 24 + this.bytes;
    const riff = new Uint8Array(12);
    riff.set([...'RIFF'].map((c) => c.charCodeAt(0)));
    new DataView(riff.buffer).setUint32(4, size, true);
    riff.set([...'WEBP'].map((c) => c.charCodeAt(0)), 8);
    out.push(riff);
    chunk('VP8X', new Uint8Array([2 | (this.alpha ? 16 : 0), 0, 0, 0, ...u24(this.width - 1), ...u24(this.height - 1)]));
    chunk('ANIM', new Uint8Array([0, 0, 0, 0, this.loop ? 0 : 1, 0]));
    for (const f of this.frames) {
      // 2: кадр не смешивать с прошлым, он всегда целый.
      chunk('ANMF', new Uint8Array([...u24(0), ...u24(0), ...u24(this.width - 1), ...u24(this.height - 1), ...u24(f.ms), 2]), f.chunks.length);
      out.push(f.chunks);
    }
    return new Blob(out, { type: 'image/webp' });
  }
}
