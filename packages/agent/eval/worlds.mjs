import * as t from '@editor/timeline';
import * as a from '../dist/index.js';
import { project, S, script } from '../test/world.mjs';

/** Шесть проектов приёмки: интервью на трёх языках, клипы с музыкой, ролик с субтитрами, съёмка без речи. */
const TALK = {
  ru: undefined,
  ky: '1: Саламатсызбы. Менин атым Айбек. | | | 1: э-э Мындай батирди оңдоо эки жүз миң сом турат. | 2: Ал канча убакытка созулат? | 1: Биз адатта үч айда бүтөбүз. | | 1: Биз адатта үч айда бүтөбүз. | 2: Рахмат, бул пайдалуу болду.',
  en: '1: Good afternoon. My name is Aibek. | | | 1: um Renovating such a flat costs two hundred thousand soms. | 2: And how long does it take? | 1: We usually finish in three months. | | 1: We usually finish in three months. | 2: Thank you, that was useful.',
};
const talk = (language) => () => project({ language, ...(TALK[language] ? { text: TALK[language] } : {}) });

function montage(name) {
  const p = project({ name });
  const all = Object.values(p.seq().items).map((i) => i.id);
  p.run(t.removeItems, { ids: all, ripple: false });
  const [v, m] = [p.by('V1'), p.by('A1')];
  for (let n = 0; n < 5; n++) p.run(t.placeClips, { at: n * 3 * S, mode: 'overwrite', clips: [{ trackId: v, mediaRefId: 'broll', sourceIn: (1 + n * 5) * S, duration: 3 * S, audio: false }] });
  p.run(t.placeClips, { at: 0, mode: 'overwrite', clips: [{ trackId: m, mediaRefId: 'song', sourceIn: 0, duration: 15 * S, audio: true }] });
  const [, x, y] = p.lane('V1');
  p.run(t.addTransition, { cuts: [{ trackId: v, fromItemId: x.id, toItemId: y.id }], type: 'cross', duration: S, align: 'center', missing: 'repeat' });
  return p;
}
async function subs(language) {
  const p = talk(language)();
  const s = a.openSession(p.world('x'), null, '0190aaaa-0000-7ccc-8ddd-eeeeeeeeeeee', false);
  await a.step(s, script({ make_captions: { size: 5 } }).think, 1);
  p.doc = s.doc;
  return p;
}
export const WORLDS = {
  talk: { ru: talk('ru'), ky: talk('ky'), en: talk('en') },
  montage: { ru: () => montage(), ky: () => montage(), en: () => montage() },
  subs: { ru: () => subs('ru'), ky: () => subs('ky'), en: () => subs('en') },
};
export { S };
