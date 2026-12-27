import { CHANNEL_MODES, FADE_SHAPES, MAX_GAIN, SOUND_PRESETS, type Effect, type SoundPresetKey } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { newEffect } from './properties.js';
import { SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const seq = { sequenceId: id };
const ids = z.array(id).min(1);

/** Каналы и высота (AU-03, «Высота и время»). */
export const setSound = defineCommand({
  id: 'timeline.setSound',
  args: z.object({ ...seq, ids, channels: z.enum(CHANNEL_MODES).optional(), pitch: z.number().min(-24).max(24).optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.audio);
    if (!items.length) refuse('NOTHING');
    for (const i of items) e.put({ ...i, audio: { ...i.audio!, ...(a.channels ? { channels: a.channels } : {}), ...(a.pitch === undefined ? {} : { pitch: a.pitch }) } });
    return e.finish();
  },
});

/** AU-02. Затухания не заходят друг на друга: длиннее, чем осталось до второго, не станет. */
export const setFade = defineCommand({
  id: 'timeline.setFade',
  args: z.object({ ...seq, ids, edge: z.enum(['in', 'out']), duration: z.int().min(0).optional(), shape: z.enum(FADE_SHAPES).optional() }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const items = e.editable(a.ids).filter((i) => i.audio);
    if (!items.length) refuse('NOTHING');
    for (const i of items) {
      const audio = { ...i.audio! };
      if (a.duration !== undefined) {
        const value = Math.min(e.snap(a.duration), i.duration - (a.edge === 'in' ? audio.fadeOut : audio.fadeIn));
        audio[a.edge === 'in' ? 'fadeIn' : 'fadeOut'] = Math.max(0, value);
      }
      if (a.shape) audio[a.edge === 'in' ? 'fadeInShape' : 'fadeOutShape'] = a.shape;
      e.put({ ...i, audio });
    }
    return e.finish();
  },
});

/** Нормализация (AU-01): каждому клипу своё усиление одним шагом. Если есть ключи, вся линия сдвигается целиком. */
export const scaleGains = defineCommand({
  id: 'timeline.scaleGains',
  args: z.object({ ...seq, items: z.array(z.object({ id, by: z.number().positive().max(100_000) })).min(1) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    let hit = false;
    for (const { id: itemId, by } of a.items) {
      const [i] = e.editable([itemId]);
      if (!i?.audio) continue;
      hit = true;
      const g = i.audio.gain;
      const top = Math.max(g.value, ...(g.keys ?? []).map((k) => k.v));
      // Упёрлись в предел: форма линии важнее, чем точное число.
      const k = top > 0 ? Math.min(by, MAX_GAIN / top) : by;
      e.put({ ...i, audio: { ...i.audio, gain: { value: g.value * k, ...(g.keys ? { keys: g.keys.map((x) => ({ ...x, v: x.v * k })) } : {}) } } });
    }
    return hit ? e.finish() : refuse('NOTHING');
  },
});

/** Эффекты готового звучания. */
export const soundPreset = (key: SoundPresetKey): Effect[] => SOUND_PRESETS[key].map(([type, params], i) => {
  const e = newEffect(type, `p${i}`, i + 1);
  return { ...e, params: { ...e.params, ...Object.fromEntries(Object.entries(params).map(([k, value]) => [k, { value }])) } };
});
