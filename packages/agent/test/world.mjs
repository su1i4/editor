import { createProjectDoc, readTranscript } from '@editor/schema';
import * as t from '@editor/timeline';
import { phrasesFrom } from './phrases.mjs';

export const S = 240_000;
/** Интервью: два голоса, пауза, повтор фразы, «э-э». Музыка на A2. Второй файл с планами. */
export function project(o = {}) {
  let doc = createProjectDoc({ sequenceName: 'Главная', preset: 'youtube1080', frameRate: '25' });
  const id = doc.sequenceOrder[0];
  let n = 0;
  const run = (c, a) => { doc = t.execute(doc, c, { sequenceId: id, ...a }, `h${n++}`); };
  const seq = () => doc.sequences[id];
  const by = (name) => Object.values(seq().tracks).find((x) => x.name === name).id;
  const text = o.text ?? '1: Добрый день. Меня зовут Айбек. | | | 1: э-э Ремонт такой квартиры стоит двести тысяч сомов. | 2: А сколько это длится по времени? | 1: Обычно мы делаем за три месяца. | | 1: Обычно мы делаем за три месяца. | 2: Спасибо, это было полезно.';
  const words = [];
  let [at, speaker] = [0.5, 0];
  for (const token of text.split(' ')) {
    if (token === '|') { at += 0.8; continue; }
    if (/^\d:$/.test(token)) { speaker = +token[0] - 1; continue; }
    const long = Math.max(0.12, token.length * 0.06);
    words.push([Math.round(at * S), Math.round((at + long) * S), token, speaker, 0]);
    at += long + 0.05;
  }
  const duration = Math.ceil(at + 1) * S;
  const tr = readTranscript({ version: 1, model: 'm', language: o.language ?? 'ru', duration, speakers: 2, words, speech: words.map((w) => [w[0], w[1]]) });
  const media = (m, name, kind, d) => { doc = t.execute(doc, t.addMedia, { id: m, assetId: `a-${m}`, name, kind, hasAudio: kind !== 'image', duration: d, interpretation: {} }); };
  media('talk', o.name ?? 'Интервью.mp4', 'video', duration);
  media('broll', 'Стройка.mp4', 'video', 30 * S);
  media('song', 'Музыка.mp3', 'audio', 600 * S);
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('V1'), mediaRefId: 'talk', sourceIn: 0, duration, audio: false }, { trackId: by('A1'), mediaRefId: 'talk', sourceIn: 0, duration, audio: true }] });
  run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: by('A2'), mediaRefId: 'song', sourceIn: 0, duration, audio: true }] });
  const parts = [
    ...phrasesFrom(words).map((p, k) => ({ id: `phrase-${k}`, mediaRefId: 'talk', kind: 'phrase', from: p.from, to: p.to, text: p.text, quality: null, meta: { speaker: p.speaker, words: p.words } })),
    ...[0, 1, 2].map((k) => ({ id: `shot-${k}`, mediaRefId: 'broll', kind: 'shot', from: k * 10 * S, to: (k + 1) * 10 * S, text: o.shot ?? 'рабочие кладут плитку', quality: 0.5 + k * 0.1, meta: { who: 'рабочие', action: o.shot ?? 'кладут плитку', place: 'стройка', size: 'medium', sign: o.sign ?? '', faces: [[k * 10 * S, 0.7, 0.2, 0.1, 0.2]], people: 1, cut: true } })),
    { id: 'shot-t', mediaRefId: 'talk', kind: 'shot', from: 0, to: duration, text: '', quality: 0.8, meta: { faces: [[0, 0.15, 0.2, 0.1, 0.2], [duration, 0.15, 0.2, 0.1, 0.2]], people: 1, cut: true } },
  ];
  return {
    id, by, run, seq, words, duration, transcripts: { talk: tr }, parts,
    get doc() { return doc; }, set doc(d) { doc = d; },
    lane: (name) => Object.values(seq().items).filter((i) => i.trackId === by(name)).sort((a, b) => a.start - b.start),
    world: (text2, w = {}) => ({
      base: doc, text: text2, transcripts: { talk: tr }, parts,
      files: [{ mediaRefId: 'talk', width: 1920, height: 1080, lufs: -24, speech: true, shots: true, described: true, language: 'ru' }, { mediaRefId: 'broll', width: 1920, height: 1080, lufs: -30, speech: false, shots: true, described: true }, { mediaRefId: 'song', lufs: -9, speech: false, shots: true, described: true }],
      memory: [], history: [], decisions: [], luts: [{ id: 'lut-1', name: 'Кино' }], presets: [], fonts: [],
      outside: { search: async (q) => { const words = q.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []; return parts.filter((x) => words.some((w) => x.text.toLowerCase().includes(w.length > 5 ? w.slice(0, -2) : w))); }, frames: async () => [], timelineFrames: async () => [], startJob: async () => 'off' },
      ...w,
      focus: { sequenceId: id, selection: [], playhead: 0, range: null, protect: [], ...w.focus },
    }),
  };
}
/** Вместо модели: список ответов по порядку. Функция видит запрос. */
export function script(...replies) {
  const seen = [];
  let n = 0;
  const think = async (r) => {
    seen.push(structuredClone({ ...r, signal: undefined }));
    let x = replies[n++] ?? { finish: { text: 'Готово.' } };
    if (typeof x === 'function') x = x(r);
    const calls = Object.entries(x).filter(([k]) => k !== 'text').map(([name, args], k) => ({ id: `call-${n}-${k}`, name: name.replace(/\d+$/, ''), args }));
    return { text: x.text ?? '', calls, usage: { input: 1, cached: 0, written: 0, output: 1 }, model: 'script', cost: 0 };
  };
  return { think, seen };
}
export const results = (r) => r.messages.flatMap((m) => m.content.filter((b) => b.type === 'result').map((b) => b.text));
