import { createProjectDoc, FRAME_RATE_KEYS, markerSchema, PRESET_KEYS, type FrameRateKey, type Track } from '@editor/schema';
import { z } from 'zod';
import { defineCommand, refuse } from './command.js';
import { SequenceEdit } from './sequence-edit.js';

const id = z.string().min(1).max(64);
const seq = { sequenceId: id };
const MAX_TRACKS = 99;

export const addTrack = defineCommand({
  id: 'timeline.addTrack',
  args: z.object({ ...seq, kind: z.enum(['video', 'audio']) }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const same = e.tracks(a.kind);
    if (same.length >= MAX_TRACKS) refuse('BLOCKED');
    const prefix = a.kind === 'video' ? 'V' : 'A';
    const numbers = same.map((t) => Number(new RegExp(`^${prefix}(\\d+)$`).exec(t.name)?.[1] ?? 0));
    const track: Track = {
      id: e.newId(), kind: a.kind, name: `${prefix}${Math.max(0, same.length, ...numbers) + 1}`,
      locked: false, syncLock: true, muted: false, solo: false, hidden: false,
    };
    const order = [...e.seq.trackOrder];
    const last = same.at(-1);
    order.splice(last ? order.indexOf(last.id) + 1 : a.kind === 'video' ? 0 : order.length, 0, track.id);
    return e.finish({ trackOrder: order, tracks: { ...e.seq.tracks, [track.id]: track } });
  },
});

export const removeTrack = defineCommand({
  id: 'timeline.removeTrack',
  args: z.object({ ...seq, trackId: id }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const track = e.track(a.trackId);
    if (track.locked) refuse('LOCKED');
    if (e.tracks(track.kind).length === 1) refuse('LAST_ONE');
    for (const i of [...e.on(track.id)]) e.remove(i);
    const { [track.id]: _gone, ...tracks } = e.seq.tracks;
    return e.finish({ trackOrder: e.seq.trackOrder.filter((t) => t !== track.id), tracks });
  },
});

export const updateTrack = defineCommand({
  id: 'timeline.updateTrack',
  args: z.object({
    ...seq, trackId: id,
    patch: z.object({
      name: z.string().trim().min(1).max(200), locked: z.boolean(), syncLock: z.boolean(), muted: z.boolean(), solo: z.boolean(), hidden: z.boolean(),
    }).partial(),
  }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const patch = Object.fromEntries(Object.entries(a.patch).filter(([, v]) => v !== undefined));
    return e.finish({ tracks: { ...e.seq.tracks, [a.trackId]: { ...e.track(a.trackId), ...patch } } });
  },
});

export const putMarker = defineCommand({
  id: 'timeline.putMarker',
  args: z.object({ ...seq, marker: markerSchema }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    const marker = { ...a.marker, at: Math.max(0, e.snap(a.marker.at)), duration: Math.max(0, e.snap(a.marker.duration)) };
    return e.finish({ markers: { ...e.seq.markers, [marker.id]: marker } });
  },
});

export const removeMarker = defineCommand({
  id: 'timeline.removeMarker',
  args: z.object({ ...seq, id }),
  run(doc, a, ctx) {
    const e = new SequenceEdit(doc, a.sequenceId, ctx);
    if (!Object.hasOwn(e.seq.markers, a.id)) refuse('NOT_FOUND');
    const { [a.id]: _gone, ...markers } = e.seq.markers;
    return e.finish({ markers });
  },
});

const name = z.string().trim().min(1).max(200);

export const addSequence = defineCommand({
  id: 'project.addSequence',
  args: z.object({ id, name, preset: z.enum(PRESET_KEYS), frameRate: z.enum(FRAME_RATE_KEYS as [FrameRateKey, ...FrameRateKey[]]) }),
  run(doc, a, ctx) {
    const made = createProjectDoc({ sequenceName: a.name, preset: a.preset, frameRate: a.frameRate });
    const s = made.sequences[made.sequenceOrder[0]!]!;
    // id дорожек тоже из команды: повтор обязан дать тот же результат.
    const tracks = s.trackOrder.map((t) => ({ ...s.tracks[t]!, id: ctx.newId() }));
    return {
      ...doc,
      sequenceOrder: [...doc.sequenceOrder, a.id],
      sequences: { ...doc.sequences, [a.id]: { ...s, id: a.id, trackOrder: tracks.map((t) => t.id), tracks: Object.fromEntries(tracks.map((t) => [t.id, t])) } },
    };
  },
});

export const renameSequence = defineCommand({
  id: 'project.renameSequence',
  args: z.object({ id, name }),
  run(doc, a) {
    const s = Object.hasOwn(doc.sequences, a.id) ? doc.sequences[a.id]! : refuse('NOT_FOUND');
    return { ...doc, sequences: { ...doc.sequences, [a.id]: { ...s, name: a.name } } };
  },
});

export const removeSequence = defineCommand({
  id: 'project.removeSequence',
  args: z.object({ id }),
  run(doc, a) {
    if (!Object.hasOwn(doc.sequences, a.id)) refuse('NOT_FOUND');
    if (doc.sequenceOrder.length === 1) refuse('LAST_ONE');
    for (const s of Object.values(doc.sequences)) for (const i of Object.values(s.items)) if (i.sequenceId === a.id) refuse('IN_USE', i.id);
    const { [a.id]: _gone, ...sequences } = doc.sequences;
    return { ...doc, sequenceOrder: doc.sequenceOrder.filter((s) => s !== a.id), sequences };
  },
});
