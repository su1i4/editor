import { createProjectDoc, defaultGraphic, defaultStyle, defaultText, loopAnim, presetAnim, type ProjectDoc } from '@editor/schema';
import { addBus, addEffect, addGraphic, addMask, addMedia, addTrack, addTransition, execute, newEffect, placeClips, setProperty, setRoute, setSend, setStripEffects, setTime } from '@editor/timeline';

const S = 240_000;
export const BLOCK = 20;
type Cmd = Parameters<typeof execute>[1];

/**
 * Ролик для замера собран теми же командами, что и в редакторе.
 * basic: один слой 1080p, минимум из раздела 27. main: 3 видеослоя, цвет, размытие, титр, переход и обработанный звук.
 * flow: замедление вдвое с дорисовкой кадров, стабилизации нет. mixer: main, но звук идёт через микшер с субмиксом, эхом и чисткой голоса.
 * keyed: хромакей над фоном и перо, которое едет за предметом. Ключи маски ставит настоящий трекер, см. page.ts.
 * cold: каждые две секунды новый эффект и новый переход, которых ещё не было на экране.
 */
export function makeProject(kind: 'basic' | 'main' | 'cold' | 'flow' | 'mixer' | 'keyed', blocks = 1): ProjectDoc {
  let doc = createProjectDoc({ sequenceName: 'Замер', preset: 'youtube1080', frameRate: '30' });
  const sequenceId = doc.sequenceOrder[0]!;
  let n = 0;
  const raw = (c: Cmd, a: object) => { doc = execute(doc, c, a as never, `b${n++}`); };
  const run = (c: Cmd, a: object) => raw(c, { sequenceId, ...a });
  for (const id of ['cam1', 'cam2', 'hd']) raw(addMedia, { id, assetId: id, name: id, kind: 'video', hasAudio: true, duration: 24 * S, interpretation: {} });
  if (kind === 'main' || kind === 'mixer') run(addTrack, { kind: 'video' });
  const tracks = Object.values(doc.sequences[sequenceId]!.tracks);
  const track = (name: string) => tracks.find((t) => t.name === name)!.id;
  const put = (name: string, ref: string, at: number, from: number, seconds: number) =>
    run(placeClips, { at: at * S, mode: 'overwrite', clips: [{ mediaRefId: ref, sourceIn: from * S, duration: seconds * S, trackId: track(name), audio: name.startsWith('A') }] });
  const on = (name: string, at?: number) => Object.values(doc.sequences[sequenceId]!.items).filter((i) => i.trackId === track(name) && (at === undefined || i.start === at * S)).map((i) => i.id);
  const set = (ids: string[], path: string[], value: unknown) => run(setProperty, { ids, path, value, at: 0 });
  const effect = (ids: string[], type: string, params: Record<string, number>) => {
    run(addEffect, { ids, type });
    for (const id of ids) {
      const e = doc.sequences[sequenceId]!.items[id]!.effects.at(-1)!;
      for (const [k, v] of Object.entries(params)) set([id], ['effects', e.id, 'params', k], v);
    }
  };

  if (kind === 'basic') {
    put('V1', 'hd', 0, 0, BLOCK);
    put('A1', 'hd', 0, 0, BLOCK);
    return doc;
  }
  if (kind === 'flow') {
    run(placeClips, { at: 0, mode: 'overwrite', clips: [{ mediaRefId: 'hd', sourceIn: S, duration: BLOCK * S, speed: 0.5, trackId: track('V1'), audio: false }] });
    run(setTime, { ids: on('V1'), interpolation: 'flow' });
    return doc;
  }
  if (kind === 'keyed') {
    put('V1', 'cam2', 0, 1, BLOCK);
    put('V2', 'cam1', 0, 1, BLOCK);
    put('V3', 'hd', 0, 1, BLOCK);
    put('A1', 'hd', 0, 1, BLOCK);
    effect(on('V2'), 'chromaKey', {});
    effect(on('V3'), 'basic', { exposure: 0.4 });
    const corner = (x: number, y: number) => ({ x, y });
    run(addMask, { itemId: on('V3')[0], effectId: null, kind: 'path', nodes: [corner(0.3, 0.3), corner(0.6, 0.25), corner(0.7, 0.6), corner(0.45, 0.75), corner(0.28, 0.55)] });
    return doc;
  }
  if (kind === 'cold') {
    const looks = ['curves', 'vhs', 'glow', 'kaleidoscope', 'halftone', 'neon', 'crt', 'clarity', 'polar', 'sketch'];
    const cuts = ['film', 'push', 'whip', 'spin', 'page', 'glitch', 'ink', 'clock', 'filmBurn'];
    for (let i = 0; i < 10; i++) { put('V1', i % 2 ? 'hd' : 'cam1', i * 2, 1 + i, 2); effect(on('V1', i * 2), looks[i]!, {}); }
    put('A1', 'hd', 0, 0, BLOCK);
    cuts.forEach((type, i) => run(addTransition, { cuts: [{ trackId: track('V1'), fromItemId: on('V1', i * 2)[0], toItemId: on('V1', i * 2 + 2)[0] }], type, duration: S / 2, align: 'center', missing: 'repeat' }));
    return doc;
  }
  for (let b = 0; b < blocks; b++) {
    const t = b * BLOCK;
    for (const name of ['V1', 'A1']) { put(name, 'cam1', t, 1, 10); put(name, 'cam2', t + 10, 2, 10); }
    put('V2', 'cam2', t, 1, BLOCK);
    put('V3', 'hd', t, 1, BLOCK);
    put('A2', 'hd', t, 1, BLOCK);
    run(addTransition, { cuts: [{ trackId: track('V1'), fromItemId: on('V1', t)[0], toItemId: on('V1', t + 10)[0] }], type: 'zoomIn', duration: S, align: 'center', missing: 'repeat' });
    run(addTransition, { cuts: [{ trackId: track('A1'), fromItemId: on('A1', t)[0], toItemId: on('A1', t + 10)[0] }], type: 'constantPower', duration: S, align: 'center', missing: 'repeat' });
    run(addGraphic, {
      trackId: track('V4'), at: t * S, duration: BLOCK * S, y: 0.85, x: 0.5,
      text: { ...defaultText('Замер движка, өмүр'), style: defaultStyle({ size: 8, weight: 800 }) },
      graphic: defaultGraphic({ anim: { in: presetAnim('typewriter'), loop: loopAnim('waveLetters') } }),
    });
  }
  effect(on('V1'), 'basic', { exposure: 0.3, contrast: 15, saturation: 20, temperature: 12 });
  for (const [name, x, y] of [['V2', 0.78, 0.25], ['V3', 0.22, 0.25]] as const) {
    set(on(name), ['motion', 'scaleX'], 0.36);
    set(on(name), ['motion', 'scaleY'], 0.36);
    set(on(name), ['motion', 'x'], x);
    set(on(name), ['motion', 'y'], y);
  }
  effect(on('V2'), 'basic', { saturation: 40 });
  effect(on('V3'), 'gaussian', {});
  effect(on('A1'), 'eq', { b3gain: 6 });
  effect(on('A1'), 'compressor', {});
  if (kind === 'mixer') {
    run(addBus, { name: 'Зал' });
    run(addBus, { name: 'Группа' });
    const [hall, group] = Object.keys(doc.sequences[sequenceId]!.buses!);
    const fx = (strip: string, ...types: string[]) => run(setStripEffects, { strip, effects: types.map((t, i) => newEffect(t, `${strip}${i}`, i)) });
    run(setSend, { strip: track('A1'), to: hall, gain: 0.4 });
    run(setRoute, { strip: track('A2'), out: group });
    fx(track('A1'), 'voiceClean', 'enhance');
    fx(hall!, 'reverb');
    fx(group!, 'multiband');
    fx('master', 'limiter');
  }
  return doc;
}
