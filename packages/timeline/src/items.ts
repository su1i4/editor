import type { Item, MediaRef, Tick } from '@editor/schema';

const v = <T>(value: T) => ({ value });

export const defaultMotion = (): Item['motion'] => ({
  x: v(0.5), y: v(0.5), scaleX: v(1), scaleY: v(1), rotation: v(0), anchorX: v(0.5), anchorY: v(0.5),
  crop: { left: v(0), right: v(0), top: v(0), bottom: v(0), feather: v(0) },
  fit: 'fit',
});

/** Клип из файла медиатеки. Место на дорожке задаёт команда. */
export function clipFrom(ref: MediaRef, o: { id: string; trackId: string; start: Tick; duration: Tick; sourceIn: Tick; audio: boolean; speed?: number; linkId?: string }): Item {
  return {
    id: o.id,
    trackId: o.trackId,
    kind: 'media',
    start: o.start,
    duration: o.duration,
    sourceIn: ref.kind === 'image' ? 0 : o.sourceIn,
    mediaRefId: ref.id,
    enabled: true,
    ...(o.linkId ? { linkId: o.linkId } : {}),
    time: { curve: v(ref.kind === 'image' ? 1 : (o.speed ?? 1)), reverse: false, interpolation: 'nearest' },
    motion: defaultMotion(),
    opacity: v(1),
    blend: 'normal',
    effects: [],
    masks: [],
    ...(o.audio ? { audio: { gain: v(1), pan: v(0), fadeIn: 0, fadeOut: 0 } } : {}),
  };
}
