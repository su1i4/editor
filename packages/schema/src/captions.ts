import type { Tick } from './time.js';

/** SRT и WebVTT (TX-24). Время в тиках. */
export type Cue = { start: Tick; end: Tick; text: string; speaker?: string };

const TICKS_PER_MS = 240;
const TIME = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;
const ms = (h: string | undefined, m: string, s: string, f: string) => (Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(f.padEnd(3, '0'));
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': '\u00a0', '&lrm;': '', '&rlm;': '' };

/** Понимает SRT, VTT и их смеси: с BOM, с Windows-переносами, без номеров и с лишними пустыми строками. */
export function parseCaptions(source: string): Cue[] {
  const lines = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  const vtt = lines[0]?.startsWith('WEBVTT') ?? false;
  const cues: Cue[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = TIME.exec(lines[i]!);
    if (!t) continue;
    const text: string[] = [];
    for (i++; i < lines.length; i++) {
      // Внутри реплики SRT бывает пустая строка. Реплика кончается там, где дальше номер и время.
      if (TIME.test(lines[i]!)) { if (/^\s*\d+\s*$/.test(text.at(-1) ?? '')) text.pop(); i--; break; }
      if (!lines[i]!.trim()) {
        const rest = lines.slice(i + 1).findIndex((l) => l.trim());
        const next = rest < 0 ? -1 : i + 1 + rest;
        if (next < 0 || TIME.test(lines[next]!) || TIME.test(lines[next + 1] ?? '') || vtt) break;
      }
      text.push(lines[i]!);
    }
    let body = text.join('\n').trim();
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(body)?.[1]?.trim();
    body = body.replace(/<\/?[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '');
    if (vtt || /&(amp|lt|gt|nbsp);/.test(body)) body = body.replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (e) => ENTITIES[e]!);
    body = body.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    const [start, end] = [ms(t[1], t[2]!, t[3]!, t[4]!) * TICKS_PER_MS, ms(t[5], t[6]!, t[7]!, t[8]!) * TICKS_PER_MS];
    if (body && end > start) cues.push({ start, end, text: body, ...(voice ? { speaker: voice } : {}) });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function stamp(t: Tick, comma: boolean): string {
  const all = Math.max(0, Math.round(t / TICKS_PER_MS));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(all / 3_600_000))}:${p(Math.floor(all / 60_000) % 60)}:${p(Math.floor(all / 1000) % 60)}${comma ? ',' : '.'}${p(all % 1000, 3)}`;
}
const clean = (cues: readonly Cue[]) => cues.map((c) => ({ ...c, text: c.text.replace(/\r/g, '').split('\n').filter((l) => l.trim()).join('\n') })).filter((c) => c.text && c.end > c.start).sort((a, b) => a.start - b.start);
export const formatSrt = (cues: readonly Cue[]): string =>
  clean(cues).map((c, i) => `${i + 1}\r\n${stamp(c.start, true)} --> ${stamp(c.end, true)}\r\n${c.text.replace(/\n/g, '\r\n')}\r\n`).join('\r\n');
export const formatVtt = (cues: readonly Cue[]): string => {
  const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return ['WEBVTT', '', ...clean(cues).flatMap((c) => [`${stamp(c.start, false)} --> ${stamp(c.end, false)}`, `${c.speaker ? `<v ${safe(c.speaker)}>` : ''}${safe(c.text)}`, ''])].join('\n');
};

/** Слова текста и где они в нём стоят. Слово это всё между пробелами. */
export const tokensOf = (content: string): { text: string; from: number; to: number }[] => [...content.matchAll(/\S+/gu)].map((m) => ({ text: m[0], from: m.index, to: m.index + m[0].length }));
