import { parseWaveform, type Asset, type MediaRef, type Waveform } from '@editor/schema';

type Slot<T> = { url: string; value: T | null };

/** Миниатюры и волны для рисования на канвасе. Грузятся, когда клип впервые появился на экране. */
export class MediaCache {
  private waves = new Map<string, Slot<Waveform>>();
  private images = new Map<string, Slot<HTMLImageElement>>();
  constructor(private readonly onLoad: () => void) {}

  wave(asset: Asset | undefined): Waveform | null {
    const url = asset?.urls?.waveform;
    if (!asset || !url) return null;
    const known = this.waves.get(asset.id);
    if (known) return known.value;
    const slot: Slot<Waveform> = { url, value: null };
    this.waves.set(asset.id, slot);
    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((b) => { slot.value = parseWaveform(b); this.onLoad(); })
      .catch(() => setTimeout(() => this.waves.delete(asset.id), 5000));
    return null;
  }

  /** Кадры ролика одной картинкой или обложка. */
  image(asset: Asset | undefined, ref: MediaRef | undefined, localPoster: string | undefined): HTMLImageElement | null {
    const key = ref?.id;
    const url = asset?.sprite?.url ?? asset?.posterUrl ?? localPoster;
    if (!key || !url) return null;
    const kind = asset?.sprite ? 's' : asset?.posterUrl ? 'p' : 'l';
    const id = `${key}/${asset?.id ?? ''}/${kind}`;
    const known = this.images.get(id);
    if (known) return known.value;
    const slot: Slot<HTMLImageElement> = { url, value: null };
    this.images.set(id, slot);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { slot.value = img; this.onLoad(); };
    img.onerror = () => setTimeout(() => this.images.delete(id), 5000);
    img.src = url;
    return null;
  }
}
