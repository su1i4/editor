import { defaultCaptionStyle, frameDuration, type CaptionStyle, type Item, type Sequence, type Tick } from '@editor/schema';
import { endOf } from '@editor/timeline';
import type { Problem } from './types.js';

/** TX-22. Что считать читаемыми субтитрами. */
export type CaptionRules = { /** Знаков в строке. */ chars: number; lines: number; /** Секунд на экране, не меньше. */ minSeconds: number; /** Знаков в секунду, не больше. */ speed: number; /** Кадров между репликами, если они не встык. */ gap: number };

const SECOND = 240_000;
/** В вертикальном кадре строка вдвое короче: 42 знака туда не влезут. */
export const captionRules = (s: Pick<Sequence, 'width' | 'height'>): CaptionRules => ({ chars: s.width >= s.height * 1.2 ? 42 : s.width >= s.height ? 32 : 24, lines: 2, minSeconds: 0.8, speed: 20, gap: 2 });
/**
 * Где интерфейс площадки закрывает кадр, в процентах высоты. У вертикального видео снизу подпись и кнопки.
 */
export const safeZone = (s: Pick<Sequence, 'width' | 'height'>): { top: number; bottom: number; side: number } => (s.width < s.height * 0.7 ? { top: 11, bottom: 14, side: 5 } : { top: 5, bottom: 5, side: 5 });

export type CaptionFault = 'fast' | 'lines' | 'long' | 'short' | 'close';
/** Сколько строк займёт реплика: по словам, как её сложит движок, с запасом на среднюю ширину буквы. */
export function captionLines(content: string, style: CaptionStyle, s: Pick<Sequence, 'width' | 'height'>): number {
  const fits = Math.max(4, Math.floor(((style.width / 100) * s.width) / ((style.style.size / 100) * s.height * 0.55)));
  return content.split('\n').reduce((n, line) => {
    let [rows, at] = [1, 0];
    for (const w of line.split(/\s+/)) { if (at && at + 1 + w.length > fits) { rows++; at = w.length; } else at += (at ? 1 : 0) + w.length; }
    return n + rows;
  }, 0);
}
/** Что не так с одной репликой. next: следующая на той же дорожке. */
export function captionFaults(i: Item, next: Item | undefined, s: Sequence, rules: CaptionRules = captionRules(s)): CaptionFault[] {
  const { content } = i.caption!;
  const out: CaptionFault[] = [];
  const seconds = i.duration / SECOND;
  if (content.replace(/\s+/g, ' ').length / seconds > rules.speed) out.push('fast');
  const style = s.tracks[i.trackId]?.captions ?? defaultCaptionStyle();
  if (captionLines(content, style, s) > rules.lines) out.push('lines');
  if (content.split('\n').some((l) => l.length > rules.chars)) out.push('long');
  if (seconds < rules.minSeconds) out.push('short');
  const gap = next ? next.start - endOf(i) : 0;
  if (gap > 0 && gap < rules.gap * frameDuration(s.fps)) out.push('close');
  return out;
}

/** CH-06 и CH-07 по дорожкам субтитров. */
export function captionProblems(s: Sequence, inside: (i: { start: Tick; duration: Tick }) => boolean, rules: CaptionRules = captionRules(s)): Problem[] {
  const out: Problem[] = [];
  const zone = safeZone(s);
  for (const t of s.trackOrder.map((x) => s.tracks[x]!).filter((x) => x.kind === 'caption' && !x.hidden && !x.muted)) {
    const list = Object.values(s.items).filter((i) => i.trackId === t.id && i.caption?.content.trim()).sort((a, b) => a.start - b.start);
    const style = t.captions ?? defaultCaptionStyle();
    if (list.some(inside) && style.dock !== 'center' && style.margin < zone[style.dock]) {
      out.push({ rule: 'CH-06', key: 'captionZone', level: 'warn', strict: 'stop', at: list[0]!.start, values: { need: zone[style.dock] }, fix: [{ id: 'timeline.setCaptionTrack', args: { trackId: t.id, style: { margin: zone[style.dock] } } }] });
    }
    list.forEach((i, n) => {
      if (!inside(i)) return;
      const base = { rule: 'CH-06', level: 'warn', at: i.start, itemId: i.id } as const;
      const faults = captionFaults(i, list[n + 1], s, rules);
      if (faults.includes('fast')) out.push({ ...base, key: 'captionFast', strict: 'stop', values: { speed: Math.round(i.caption!.content.length / (i.duration / SECOND)), limit: rules.speed } });
      if (faults.includes('lines')) out.push({ ...base, key: 'captionLines', strict: 'stop', values: { limit: rules.lines } });
      if (faults.includes('short')) out.push({ ...base, key: 'captionShort', strict: 'warn', values: { seconds: rules.minSeconds } });
    });
  }
  return out;
}
