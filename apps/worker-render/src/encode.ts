import { EXPORT_FORMATS, videoBitrate, type ResolvedExport } from '@editor/schema';

const CRF = {
  h264: { low: 28, medium: 23, high: 19, max: 15 },
  hevc: { low: 30, medium: 26, high: 22, max: 18 },
  av1: { low: 45, medium: 36, high: 28, max: 20 },
  vp9: { low: 40, medium: 34, high: 28, max: 20 },
} as const;

function rate(s: ResolvedExport, crf: number, constantQuality: string[] = []): string[] {
  if (s.rate === 'quality') return ['-crf', String(crf), ...constantQuality];
  const b = videoBitrate(s);
  const cbr = s.rate === 'cbr';
  return ['-b:v', String(b), '-maxrate', String(cbr ? b : Math.round(b * 1.5)), '-bufsize', String(cbr ? b : b * 2), ...(cbr ? ['-minrate', String(b)] : [])];
}

/** Как сжать сырые кадры. Все куски ролика сжимаются одинаково, поэтому потом склеиваются без потерь. */
export function videoArgs(s: ResolvedExport): string[] {
  const gop = ['-g', String(Math.max(1, Math.round((s.gop * s.fps.num) / s.fps.den)))];
  const color = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];
  switch (s.format) {
    case 'h264':
      return ['-c:v', 'libx264', '-preset', 'medium', ...rate(s, CRF.h264[s.quality]), ...(s.profile === 'auto' ? [] : ['-profile:v', s.profile]), ...gop, ...color];
    case 'hevc':
      return ['-c:v', 'libx265', '-preset', 'medium', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', ...rate(s, CRF.hevc[s.quality]), ...gop, ...color];
    case 'av1':
    case 'av1-webm': {
      // SVT-AV1 держит постоянный битрейт только в режиме трансляций, поэтому здесь cbr работает как vbr без запаса.
      const b = s.rate === 'quality' ? ['-crf', String(CRF.av1[s.quality])] : ['-b:v', String(videoBitrate(s))];
      return ['-c:v', 'libsvtav1', '-preset', '7', ...b, ...gop, ...color];
    }
    case 'vp9':
      return ['-c:v', 'libvpx-vp9', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3', ...rate(s, CRF.vp9[s.quality], ['-b:v', '0']), ...(s.alpha ? ['-auto-alt-ref', '0'] : []), ...gop, ...color];
    default:
      throw new Error(`Формат ${s.format} сервер не делает`);
  }
}

/** Метка цвета прямо в кадрах: FFmpeg 8 берёт её оттуда, а параметры выхода пропускает. Без неё плееры гадают, и цвет плывёт. */
export const TAG709 = 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';
export const pixelFormat = (s: ResolvedExport) => (s.alpha ? 'yuva420p' : 'yuv420p');
export const audioArgs = (s: ResolvedExport) => ['-c:a', EXPORT_FORMATS[s.format].audio === 'opus' ? 'libopus' : 'aac', '-b:a', `${s.audioKbps}k`];
