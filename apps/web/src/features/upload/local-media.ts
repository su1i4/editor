import type { AssetKind } from '@editor/schema';
import { secondsToTicks } from '@editor/schema';
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';

export type LocalInfo = { kind?: AssetKind; duration?: number; hasAudio?: boolean; poster?: string };

const seconds = async (p: Promise<number>) => {
  const s = await p;
  return Number.isFinite(s) && s > 0 ? secondsToTicks(s) : undefined;
};

/** Заглядывает в файл на диске, не дожидаясь сервера. Чего браузер не понял, расскажет сервер. */
export async function inspectLocal(file: File): Promise<LocalInfo> {
  if (file.type.startsWith('image/')) {
    try {
      const bitmap = await createImageBitmap(file, { resizeWidth: 320, resizeQuality: 'medium' });
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      bitmap.close();
      return { kind: file.type === 'image/gif' ? undefined : 'image', poster: await toUrl(canvas) };
    } catch {
      return {};
    }
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead())) return {};
    const video = await input.getPrimaryVideoTrack();
    if (!video) {
      const audio = await input.getPrimaryAudioTrack();
      return audio ? { kind: 'audio', hasAudio: true, duration: await seconds(audio.computeDuration()) } : {};
    }
    const duration = await seconds(video.computeDuration());
    const hasAudio = (await input.getPrimaryAudioTrack()) !== null;
    if (!(await video.canDecode())) return { kind: 'video', duration, hasAudio };
    const sink = new CanvasSink(video, { width: 320 });
    const first = await video.getFirstTimestamp();
    const frame = await sink.getCanvas(Math.max(first, Math.min(1, (duration ?? 0) / 240_000 / 10)));
    return { kind: 'video', duration, hasAudio, poster: frame ? await toUrl(frame.canvas) : undefined };
  } catch {
    return {};
  } finally {
    input.dispose();
  }
}

async function toUrl(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<string> {
  const blob =
    'convertToBlob' in canvas
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
      : await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('toBlob'))), 'image/jpeg', 0.8));
  return URL.createObjectURL(blob);
}
