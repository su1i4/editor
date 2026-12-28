import { safeZone, type CaptionRules } from '@editor/checks';
import { defaultCaptionStyle, type CaptionStyle, type Sequence, type SpeechLanguage } from '@editor/schema';
import { addCaptionTrack, removeItems, removeTrack, type Command } from '@editor/timeline';
import { keywordsOf, type AutoCue } from './captions.js';

export type Step = { command: Command; args: Record<string, unknown> };
export const captionTracks = (s: Sequence) => s.trackOrder.map((x) => s.tracks[x]!).filter((x) => x.kind === 'caption');

/**
 * TX-20. Дорожка субтитров из готовых реплик: её ставят и кнопка «Автосубтитры», и помощник.
 * replace: прежняя дорожка того же языка уходит. Вид новой берётся у той, что уже есть.
 */
export function captionSteps(seq: Sequence, cues: readonly AutoCue[], o: {
  language: SpeechLanguage; rules: CaptionRules; replace: boolean; active: boolean; keywords: boolean; speaker?: ((c: AutoCue) => string | undefined) | undefined; style?: Partial<CaptionStyle['style']> | undefined; dock?: CaptionStyle['dock'] | undefined;
}): Step[] | { locked: string } {
  const steps: Step[] = [];
  const old = captionTracks(seq);
  const same = old.find((x) => x.language === o.language);
  if (same && o.replace) {
    if (same.locked) return { locked: same.id };
    const ids = Object.values(seq.items).filter((i) => i.trackId === same.id).map((i) => i.id);
    if (ids.length) steps.push({ command: removeItems as unknown as Command, args: { sequenceId: seq.id, ids, ripple: false } });
    steps.push({ command: removeTrack as unknown as Command, args: { sequenceId: seq.id, trackId: same.id } });
  }
  const tall = seq.width < seq.height;
  const look = old[0]?.captions ?? defaultCaptionStyle();
  const zone = safeZone(seq);
  const style = { ...look.style, ...(old.length ? {} : { size: tall ? 4 : look.style.size }), ...o.style };
  const dock = o.dock ?? look.dock;
  steps.push({
    command: addCaptionTrack as unknown as Command,
    args: {
      sequenceId: seq.id, language: o.language, name: o.language.toUpperCase(),
      style: {
        rules: o.rules, style, dock, ...(old.length && !o.dock ? {} : { margin: Math.max(look.margin, dock === 'top' ? zone.top : zone.bottom) }),
        ...(o.active && !look.active ? { active: { color: '#ffd54a', box: null, scale: tall ? 1.1 : 1 } } : {}), ...(o.keywords && !look.keywords ? { keywords: { color: '#7ee081', weight: 900 } } : {}),
      },
      cues: cues.map((c) => { const speaker = o.speaker?.(c); return { start: c.start, end: c.end, text: c.text, words: c.words, ...(speaker ? { speaker } : {}), ...(o.keywords ? { keys: keywordsOf(c.text) } : {}) }; }),
    },
  });
  return steps;
}
