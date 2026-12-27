import { ALL_FORMATS, BlobSource, getEncodableVideoCodecs, Input } from 'mediabunny';
import { NEUTRAL_COLOR, type Layer, type Scene } from './scene';
import { inputFrom, type MediaLocation } from './source';
import { frameDuration, secondsToTicks, type Rational } from '@editor/schema';

export type MediaInfo = {
  file: File;
  width: number;
  height: number;
  codec: string;
  seconds: number;
  hasAudio: boolean;
};

export async function probe(file: File): Promise<MediaInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead())) throw new Error(`«${file.name}»: формат не поддерживается`);
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error(`«${file.name}»: нет видеодорожки`);
    if (!(await video.canDecode())) {
      throw new Error(`«${file.name}»: браузер не декодирует ${(await video.getCodec()) ?? 'этот кодек'}`);
    }
    return {
      file,
      width: await video.getDisplayWidth(),
      height: await video.getDisplayHeight(),
      codec: (await video.getCodec()) ?? '?',
      seconds: await video.computeDuration(),
      hasAudio: (await input.getPrimaryAudioTrack()) !== null,
    };
  } finally {
    input.dispose();
  }
}

/** Прочитает ли этот браузер видео из файла. */
export async function inputCanDecode(at: MediaLocation): Promise<boolean> {
  const input = inputFrom(at);
  try {
    const video = await input.getPrimaryVideoTrack();
    return !!video && (await video.canDecode());
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

/** Какие кодеки видео этот браузер умеет записывать в таком размере. */
export const encodableVideo = (width: number, height: number): Promise<string[]> => getEncodableVideoCodecs(['avc', 'hevc', 'av1', 'vp9'], { width, height });

const FPS: Rational = { num: 30, den: 1 };
const LAYOUT = [
  { x: 0.5, y: 0.5, scale: 1, opacity: 1, volume: 1, color: NEUTRAL_COLOR },
  { x: 0.76, y: 0.26, scale: 0.4, opacity: 0.9, volume: 0, color: { ...NEUTRAL_COLOR, saturation: 1.3, temperature: 0.4 } },
  { x: 0.24, y: 0.74, scale: 0.4, opacity: 0.9, volume: 0, color: { ...NEUTRAL_COLOR, exposure: 0.4, contrast: 1.2 } },
];

/** Всегда три слоя: если файлов меньше, они повторяются. Декодеров при этом всё равно три. */
export function buildScene(media: MediaInfo[]): { scene: Scene; mediaOf: MediaInfo[] } {
  const mediaOf = LAYOUT.map((_, i) => media[i % media.length]);
  const layers: Layer[] = LAYOUT.map((l, i) => {
    const step = frameDuration(FPS);
    const duration = Math.max(step, Math.floor(secondsToTicks(mediaOf[i].seconds) / step) * step);
    return { id: `v${i + 1}`, name: mediaOf[i].file.name, start: 0, sourceIn: 0, duration, ...l };
  });
  return {
    mediaOf,
    scene: { width: 1920, height: 1080, fps: FPS, layers, duration: Math.max(...layers.map((l) => l.duration)) },
  };
}
