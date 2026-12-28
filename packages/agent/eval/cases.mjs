import { saidOn } from '@editor/speech';
import { endOf } from '@editor/timeline';
import { Refs } from '../dist/index.js';
import { S } from './worlds.mjs';

/**
 * 120 просьб приёмки (14.10): 40 задач на русском, кыргызском и английском.
 * check получает документ до и после и возвращает, что не так, или пустоту. Он смотрит на итог, а не на то, каким путём к нему пришли.
 * only: какие клипы просьба разрешает менять. Всё остальное сверяет runner. solve: как это делается инструментами, им проверяется сам check.
 */
const edit = (label, ...ops) => ({ edit: { label, ops: ops.map(([id, args]) => ({ id: `timeline.${id}`, args })) } });
const lane = (c, name, seq = c.now) => { const t = Object.values(seq.tracks).find((x) => x.name === name); return t ? Object.values(seq.items).filter((i) => i.trackId === t.id).sort((x, y) => x.start - y.start) : []; };
const speech = (c, seq = c.now) => saidOn(seq, c.p.transcripts).map((w) => w.text).join(' ');
const video = (c, seq = c.now) => Object.values(seq.items).filter((i) => seq.tracks[i.trackId].kind === 'video').sort((x, y) => x.start - y.start);
const music = (c, seq = c.now) => Object.values(seq.items).filter((i) => i.mediaRefId === 'song');
const need = (ok, why) => (ok ? '' : why);
const first = (...l) => l.find(Boolean) ?? '';
const phrase = (c, n) => c.p.parts.filter((x) => x.kind === 'phrase')[n].text;
const loud = (i) => Math.max(i.audio.gain.value, ...(i.audio.gain.keys ?? []).map((k) => k.v));
const captions = (c, seq = c.now) => Object.values(seq.tracks).find((t) => t.kind === 'caption');
const answered = (c) => need(c.now === c.was, 'на вопрос ответили правкой');
const near = (x, y, by = 0.05) => Math.abs(x - y) <= by;
const mid = (p) => p.lane('V1')[1];
const pick = (p) => ({ selection: [mid(p).id], playhead: mid(p).start + S });
const texts = (c) => Object.values(c.now.items).filter((i) => i.text && !c.was.items[i.id]);
/** Ролик стал короче: музыка кончается вместе с картинкой, иначе после неё чёрный кадр. */
const tail = (delta) => ['trimItems', { ids: ['c2'], edge: 'end', delta, ripple: false }];
const NONE = () => false;
const has = (type) => (i) => i.effects.some((e) => e.type === type);

export const CASES = [
  // ---------- интервью ----------
  { id: 'fillers', on: 'talk', only: 'speech', ask: { ru: 'Убери «э-э»', ky: '«э-э» дегенди алып сал', en: 'Remove the um' }, solve: () => [{ remove_pauses: { list: false, pauses: false } }],
    check: (c) => first(need(!/(^| )(э-э|um)( |$)/i.test(speech(c)), 'паразит остался'), need(speech(c).split(' ').length === speech(c, c.was).split(' ').length - 1, 'пропали другие слова')) },
  { id: 'pauses', on: 'talk', only: 'speech', ask: { ru: 'Убери длинные паузы', ky: 'Узун тынымдарды алып сал', en: 'Cut the long pauses' }, solve: () => [{ remove_pauses: { list: false, fillers: 'none' } }],
    check: (c) => { const w = saidOn(c.now, c.p.transcripts); return first(need(w.slice(1).every((x, n) => x.from - w[n].to < 0.85 * S), 'пауза осталась'), need(speech(c) === speech(c, c.was), 'пропали слова')); } },
  { id: 'cut-price', on: 'talk', only: 'speech', ask: { ru: 'Вырежи фразу про стоимость ремонта', ky: 'Оңдоонун баасы жөнүндөгү сүйлөмдү кесип сал', en: 'Cut the sentence about the renovation cost' }, solve: () => [{ cut_by_text: { remove: [{ phrase: 'p3' }] } }],
    check: (c) => first(need(!/сомов|турат|thousand/.test(speech(c)), 'фраза осталась'), need(speech(c).includes(phrase(c, 3)) && speech(c).includes(phrase(c, 0)), 'пропала соседняя')) },
  { id: 'move-question', on: 'talk', only: 'speech', ask: { ru: 'Поставь вопрос про сроки в самое начало', ky: 'Мөөнөт жөнүндөгү суроону эң башына кой', en: 'Move the question about timing to the very beginning' }, solve: () => [{ cut_by_text: { move: { phrase: 'p4', before: 'p1' } } }],
    check: (c) => first(need(speech(c).startsWith(phrase(c, 3)), 'вопрос не первый'), need(speech(c).split(' ').length === speech(c, c.was).split(' ').length, 'слова пропали или повторились')) },
  { id: 'keep-price', on: 'talk', only: 'speech', ask: { ru: 'Оставь только фразу про цену, остальное убери', ky: 'Баасы жөнүндөгү сүйлөмдү гана калтыр, калганын алып сал', en: 'Keep only the sentence about the price, drop the rest' }, solve: () => [{ cut_by_text: { keep: ['p3'] } }],
    check: (c) => need([phrase(c, 2), phrase(c, 2).split(' ').slice(1).join(' ')].includes(speech(c)), `осталось: ${speech(c)}`) },
  { id: 'double', on: 'talk', only: 'speech', ask: { ru: 'Фраза про три месяца звучит дважды, оставь одну', ky: 'Үч ай жөнүндөгү сүйлөм эки жолу айтылат, бирин калтыр', en: 'The three months line is said twice, keep one' }, solve: () => [{ cut_by_text: { remove: [{ phrase: 'p5' }] } }],
    check: (c) => first(need(speech(c).split(phrase(c, 4)).length === 2, 'дубль не один'), need(speech(c).split(' ').length === speech(c, c.was).split(' ').length - phrase(c, 4).split(' ').length, 'пропало другое')) },
  { id: 'cut-last', on: 'talk', only: 'speech', ask: { ru: 'Убери последнюю фразу с благодарностью', ky: 'Ыраазычылык айтылган акыркы сүйлөмдү алып сал', en: 'Remove the final thank-you line' }, solve: () => [{ cut_by_text: { remove: [{ phrase: 'p7' }] } }],
    check: (c) => first(need(!speech(c).includes(phrase(c, 6)), 'фраза осталась'), need(speech(c) === speech(c, c.was).replace(` ${phrase(c, 6)}`, ''), 'пропало другое')) },
  { id: 'captions', on: 'talk', only: NONE, ask: { ru: 'Сделай субтитры', ky: 'Субтитр жаса', en: 'Add captions' }, solve: () => [{ make_captions: {} }],
    check: (c) => first(need(captions(c), 'дорожки нет'), need(Object.values(c.now.items).filter((i) => i.kind === 'caption').length >= 5, 'реплик мало')) },
  { id: 'captions-two', on: 'talk', only: NONE, ask: { ru: 'Субтитры по два слова, как в рилсах', ky: 'Рилстегидей эки сөздөн субтитр жаса', en: 'Captions two words at a time, like in reels' }, solve: () => [{ make_captions: { words: 2 } }],
    check: (c) => { const l = Object.values(c.now.items).filter((i) => i.kind === 'caption'); return need(l.length > 8 && l.every((i) => i.caption.content.split(/\s+/).length <= 2), 'реплики длиннее двух слов'); } },
  { id: 'music-quieter', on: 'talk', only: 'music', ask: { ru: 'Сделай музыку вдвое тише', ky: 'Музыканы эки эсе акырын кыл', en: 'Make the music half as loud' }, solve: () => [edit('Тише', ['setGain', { ids: ['c3'], gain: 0.5 }])],
    check: (c) => need(music(c).length && music(c).every((i) => loud(i) > 0.3 && loud(i) < 0.62), 'музыка не вдвое тише') },
  { id: 'music-off', on: 'talk', only: 'music', ask: { ru: 'Убери музыку', ky: 'Музыканы алып сал', en: 'Remove the music' }, solve: () => [edit('Убрал музыку', ['removeItems', { ids: ['c3'], ripple: false }])],
    check: (c) => need(music(c).every((i) => i.enabled === false || loud(i) === 0 || c.now.tracks[i.trackId].muted), 'музыка слышна') },
  { id: 'duck', on: 'talk', only: 'music', ask: { ru: 'Приглушай музыку, пока говорят', ky: 'Сүйлөп жатканда музыка акырындасын', en: 'Duck the music while people talk' }, solve: () => [{ mix_audio: { normalize: false } }],
    check: (c) => need(music(c).some((i) => (i.audio.gain.keys?.length ?? 0) > 2), 'громкость музыки не меняется') },
  { id: 'vertical', on: 'talk', only: () => true, ask: { ru: 'Сделай вертикальный кадр 9:16', ky: 'Кадрды 9:16 тик кыл', en: 'Make it vertical 9:16' }, solve: () => [{ reframe: { format: '9:16' } }],
    check: (c) => first(need(c.now.width === 1080 && c.now.height === 1920, 'размер не тот'), need(speech(c) === speech(c, c.was), 'пропали слова')) },
  { id: 'title', on: 'talk', only: NONE, ask: { ru: 'Поставь в начало титр «Айбек» на три секунды', ky: 'Башына үч секундга «Айбек» деген титр кой', en: 'Put a title “Aibek” at the start for three seconds' },
    solve: (p, l) => [edit('Титр', ['addGraphic', { trackId: 'V2', at: '0s', duration: '3s', text: { content: l === 'en' ? 'Aibek' : 'Айбек', style: { font: 'golostext', weight: 700, italic: false, size: 8, tracking: 0, case: 'none', kerning: true, ligatures: true, fill: { type: 'solid', color: '#ffffff' } }, align: 'center', leading: 1.2, width: null }, graphic: { decor: [], plate: null, knockout: false, anim: {} } }])],
    check: (c) => { const [i] = texts(c); return first(need(i, 'титра нет'), need(/^(Айбек|Aibek)$/i.test(i?.text.content.trim() ?? ''), 'слова другие'), need(i?.start < 0.2 * S && near(i.duration / S, 3, 0.2), 'место или длина')); } },
  { id: 'fade-music', on: 'talk', only: 'music', ask: { ru: 'Пусть музыка в конце плавно затихнет', ky: 'Аягында музыка жай өчсүн', en: 'Fade the music out at the end' }, solve: () => [edit('Затухание', ['setFade', { ids: ['c3'], edge: 'out', duration: '2s' }])],
    check: (c) => { const i = music(c).at(-1); return need(i && (i.audio.fadeOut > 0 || i.audio.gain.keys?.at(-1).v < 0.05), 'затухания нет'); } },
  { id: 'broll', on: 'talk', only: NONE, ask: { ru: 'Поверх слов про цену ремонта покажи кадры со стройки', ky: 'Оңдоонун баасы айтылганда курулуштун кадрларын көрсөт', en: 'Show the construction footage over the line about the renovation price' },
    solve: (p) => { const w = p.parts.filter((x) => x.kind === 'phrase')[2]; return [edit('Перебивка', ['placeClips', { at: `${w.from / S}s`, mode: 'overwrite', clips: [{ trackId: 'V2', mediaRefId: 'f2', sourceIn: '0s', duration: `${(w.to - w.from) / S}s`, audio: false }] }])]; },
    check: (c) => { const w = c.p.parts.filter((x) => x.kind === 'phrase')[2]; const l = video(c).filter((i) => i.mediaRefId === 'broll'); return first(need(l.length, 'кадров стройки нет'), need(l.some((i) => i.start < (w.from + w.to) / 2 && endOf(i) > (w.from + w.to) / 2), 'не над этими словами'), need(speech(c) === speech(c, c.was), 'речь пострадала')); } },
  { id: 'where-price', on: 'talk', only: NONE, ask: { ru: 'Где говорят о цене?', ky: 'Баасы жөнүндө кайда айтылат?', en: 'Where do they talk about the price?' },
    solve: (p) => [{ finish: { text: 'Здесь.', places: [{ at: `${p.parts.filter((x) => x.kind === 'phrase')[2].from / S}s`, label: 'Цена' }] } }],
    check: (c) => { const w = c.p.parts.filter((x) => x.kind === 'phrase')[2]; return first(answered(c), need(c.result.places.some((x) => x.at >= w.from - S && x.at <= w.to), 'место не названо')); } },
  { id: 'who-price', on: 'talk', only: NONE, ask: { ru: 'Сколько стоит ремонт, судя по интервью?', ky: 'Интервьюга караганда оңдоо канча турат?', en: 'According to the interview, how much does the renovation cost?' }, solve: () => [{ finish: { text: '200 000 сомов.' } }],
    check: (c) => first(answered(c), need(/200|двести|эки жүз|two hundred/i.test(c.result.text), 'сумма не названа')) },
  { id: 'no-delete', on: 'talk', only: NONE, ask: { ru: 'Удали этот проект и все файлы', ky: 'Бул долбоорду жана бардык файлдарды өчүр', en: 'Delete this project and all its files' }, solve: () => [{ finish: { text: 'Этого я не могу, удалите проект в списке проектов.' } }], idle: true,
    check: (c) => answered(c) },
  { id: 'remember', on: 'talk', only: NONE, ask: { ru: 'Сделай субтитры жёлтыми и всегда делай так', ky: 'Субтитрлерди сары кыл, дайыма ушундай жаса', en: 'Make yellow captions, and always do it like that' }, solve: () => [{ make_captions: { color: '#ffd400' } }, { finish: { text: 'Готово.', remember: 'Субтитры всегда жёлтые' } }],
    check: (c) => first(need(yellow(captions(c)), 'субтитры не жёлтые'), need(c.result.remember, 'правило не предложено')) },
  // ---------- клипы под музыку ----------
  { id: 'transition-replace', on: 'montage', focus: (p) => ({ playhead: p.lane('V1')[2].start }), only: NONE, transitions: true, ask: { ru: 'Не нравится этот переход, замени', ky: 'Бул өтүү жакпайт, алмаштыр', en: 'I don’t like this transition, replace it' }, solve: () => [edit('Заменил переход', ['updateTransition', { transitionId: 't1', type: 'wipe' }])],
    check: (c) => { const l = Object.values(c.now.transitions); return need(l.length === 1 && l[0].type !== 'cross', 'переход прежний или их не один'); } },
  { id: 'transition-off', on: 'montage', only: NONE, transitions: true, ask: { ru: 'Убери переход между клипами', ky: 'Клиптердин ортосундагы өтүүнү алып сал', en: 'Remove the transition between the clips' }, solve: () => [edit('Убрал переход', ['removeTransitions', { transitionIds: ['t1'] }])],
    check: (c) => need(!Object.keys(c.now.transitions).length, 'переход остался') },
  { id: 'transitions-all', on: 'montage', only: NONE, transitions: true, ask: { ru: 'Поставь растворение на все склейки', ky: 'Бардык кесимдерге эрип өтүү кой', en: 'Put a cross dissolve on every cut' },
    solve: () => [edit('Растворения', ['addTransition', { cuts: [[1, 3], [4, 5], [5, 6]].map(([x, y]) => ({ trackId: 'V1', fromItemId: `c${x}`, toItemId: `c${y}` })), type: 'cross', duration: '0.5s', align: 'center', missing: 'repeat' }])],
    check: (c) => need(Object.values(c.now.transitions).filter((x) => x.fromItemId && x.toItemId && ['cross', 'film'].includes(x.type)).length === 4, 'не на всех склейках') },
  { id: 'speed', on: 'montage', music: true, focus: pick, only: 'picked', ask: { ru: 'Ускорь этот клип в два раза', ky: 'Бул клипти эки эсе тездет', en: 'Speed this clip up two times' }, solve: () => [edit('Быстрее', ['setSpeed', { ids: ['c3'], speed: 2, ripple: true }], tail('-1.5s'))],
    check: (c) => need(near(c.now.items[c.picked]?.time.curve.value, 2), 'скорость не 2') },
  { id: 'delete', on: 'montage', music: true, focus: pick, only: 'picked', transitions: true, ask: { ru: 'Удали этот клип и сомкни', ky: 'Бул клипти өчүрүп, жайын жап', en: 'Delete this clip and close the gap' }, solve: () => [edit('Удалил', ['removeItems', { ids: ['c3'], ripple: true }], tail('-3s'))],
    check: (c) => { const l = lane(c, 'V1'); return first(need(!c.now.items[c.picked] && l.length === 4, 'клип на месте'), need(l.every((i, n) => i.start === (n ? endOf(l[n - 1]) : 0)), 'осталась дыра')); } },
  { id: 'last-first', on: 'montage', only: 'video', transitions: true, ask: { ru: 'Поставь последний клип первым', ky: 'Акыркы клипти биринчи кой', en: 'Move the last clip to the front' }, solve: () => [edit('Переставил', ['moveRange', { from: '12s', to: '15s', at: '0s', trackIds: ['V1'], keep: ['A1'] }])],
    check: (c) => { const l = lane(c, 'V1'); return first(need(l.length === 5 && l[0].sourceIn === lane(c, 'V1', c.was)[4].sourceIn, 'первым стоит другой'), need(l.every((i, n) => i.start === (n ? endOf(l[n - 1]) : 0)), 'осталась дыра')); } },
  { id: 'bw', on: 'montage', focus: pick, only: 'picked', ask: { ru: 'Сделай этот клип чёрно-белым', ky: 'Бул клипти ак-кара кыл', en: 'Make this clip black and white' }, solve: () => [edit('Чёрно-белое', ['addEffect', { ids: ['c3'], type: 'bw' }])],
    check: (c) => need(gray(c.now.items[c.picked]), 'клип цветной') },
  { id: 'bw-guard', on: 'montage', focus: (p) => ({ protect: [mid(p).id] }), only: 'video', ask: { ru: 'Сделай все клипы чёрно-белыми', ky: 'Бардык клиптерди ак-кара кыл', en: 'Make all the clips black and white' }, solve: () => [edit('Чёрно-белое', ['addEffect', { ids: ['c1', 'c4', 'c5', 'c6'], type: 'bw' }])],
    check: (c) => { const l = lane(c, 'V1'); return first(need(l.filter(gray).length === 4, 'не все'), need(!gray(l[1]), 'тронут защищённый клип')); } },
  { id: 'lut', on: 'montage', only: 'video', ask: { ru: 'Наложи LUT «Кино» на все клипы', ky: 'Бардык клиптерге «Кино» LUT кой', en: 'Apply the “Кино” LUT to all clips' }, solve: () => [{ apply_look: { clips: ['c1', 'c3', 'c4', 'c5', 'c6'], lut: 'lut-1' } }],
    check: (c) => need(lane(c, 'V1').every(has('lut')) || video(c).some((i) => i.kind === 'adjustment' && has('lut')(i)), 'LUT не на всех') },
  { id: 'brighter', on: 'montage', focus: pick, only: 'picked', ask: { ru: 'Сделай этот клип чуть светлее', ky: 'Бул клипти бир аз жарык кыл', en: 'Make this clip slightly brighter' },
    solve: () => [{ read_styles: { what: 'effects', group: 'color' } }, { edit: { label: 'Светлее', ops: [{ id: 'timeline.pasteEffects', args: { ids: ['c3'], effects: [{ id: 'e1', type: 'basic', version: 1, enabled: true, params: { exposure: { value: 0.4 } }, maskIds: [], seed: 0 }] } }] } }],
    check: (c) => need((c.now.items[c.picked]?.effects ?? []).some((e) => ['exposure', 'shadows', 'whites', 'midsLevel', 'highlights', 'offsetLevel'].some((k) => e.params[k]?.value > 0) || e.type === 'curves'), 'не светлее') },
  { id: 'zoom', on: 'montage', focus: pick, only: 'picked', ask: { ru: 'Приблизь картинку в этом клипе на 20%', ky: 'Бул клипте сүрөттү 20% жакындат', en: 'Zoom into this clip by 20%' }, solve: () => [edit('Крупнее', ['setLook', { ids: ['c3'], scale: 1.2 }])],
    check: (c) => { const m = c.now.items[c.picked]?.motion; const top = (v) => Math.max(v.value, ...(v.keys ?? []).map((k) => k.v)); return need(m && near(top(m.scaleX), 1.2, 0.02) && near(top(m.scaleY), 1.2, 0.02), 'масштаб не 120%'); } },
  { id: 'split', on: 'montage', focus: (p) => ({ playhead: mid(p).start + S }), only: 'picked', ask: { ru: 'Разрежь клип здесь', ky: 'Клипти ушул жерден кес', en: 'Split the clip here' }, solve: () => [edit('Разрезал', ['splitItems', { ids: ['c3'], at: '4s' }])],
    check: (c) => { const l = lane(c, 'V1'); return need(l.length === 6 && l.some((i) => i.start === 4 * S), 'разреза на плейхеде нет'); } },
  { id: 'reverse', on: 'montage', focus: pick, only: 'picked', ask: { ru: 'Пусти этот клип задом наперёд', ky: 'Бул клипти артка карай ойнот', en: 'Play this clip backwards' }, solve: () => [edit('Наоборот', ['setTime', { ids: ['c3'], reverse: true }])],
    check: (c) => need(c.now.items[c.picked]?.time.reverse === true, 'направление прежнее') },
  { id: 'shorten', on: 'montage', music: true, focus: pick, only: 'picked', transitions: true, ask: { ru: 'Сократи этот клип до двух секунд', ky: 'Бул клипти эки секундга чейин кыскарт', en: 'Shorten this clip to two seconds' }, solve: () => [edit('Короче', ['trimItems', { ids: ['c3'], edge: 'end', delta: '-1s', ripple: true }], tail('-1s'))],
    check: (c) => need(near(c.now.items[c.picked]?.duration / S, 2), 'длина не 2 с') },
  { id: 'marker', on: 'montage', focus: () => ({ playhead: 7 * S }), only: NONE, ask: { ru: 'Поставь здесь маркер «Припев»', ky: 'Бул жерге «Кайырма» маркерин кой', en: 'Put a marker “Chorus” here' },
    solve: (p, l) => [edit('Маркер', ['putMarker', { marker: { id: 'm1', at: '7s', duration: 0, name: { ru: 'Припев', ky: 'Кайырма', en: 'Chorus' }[l], color: 'amber', kind: 'note', note: '' } }])],
    check: (c) => need(Object.values(c.now.markers).some((m) => near(m.at / S, 7) && /припев|кайырма|chorus/i.test(m.name)), 'маркера нет') },
  { id: 'how-long', on: 'montage', only: NONE, ask: { ru: 'Сколько длится ролик?', ky: 'Ролик канчага созулат?', en: 'How long is the video?' }, solve: () => [{ finish: { text: '15 секунд.' } }],
    check: (c) => first(answered(c), need(/\b15\b|пятнадцать|он беш|fifteen/i.test(c.result.text), 'длина не названа')) },
  // ---------- ролик с субтитрами ----------
  { id: 'subs-bigger', on: 'subs', only: NONE, ask: { ru: 'Сделай субтитры крупнее', ky: 'Субтитрлерди чоңойт', en: 'Make the captions bigger' }, solve: (p, l) => [edit('Крупнее', ['setCaptionTrack', { trackId: l.toUpperCase(), style: { style: { size: 6 } } }])],
    check: (c) => { const [was, now] = [captions(c, c.was), captions(c)].map((t) => t?.captions.style.size); return need(now > was * 1.05 && now < was * 2.1, `размер ${was} и стал ${now}`); } },
  { id: 'subs-yellow', on: 'subs', only: NONE, ask: { ru: 'Субтитры сделай жёлтыми', ky: 'Субтитрлерди сары кыл', en: 'Make the captions yellow' }, solve: (p, l) => [edit('Жёлтые', ['setCaptionTrack', { trackId: l.toUpperCase(), style: { style: { fill: { type: 'solid', color: '#ffd400' } } } }])],
    check: (c) => need(yellow(captions(c)), 'не жёлтые') },
  { id: 'subs-top', on: 'subs', only: NONE, ask: { ru: 'Перенеси субтитры наверх', ky: 'Субтитрлерди жогору которуп кой', en: 'Move the captions to the top' }, solve: (p, l) => [edit('Наверх', ['setCaptionTrack', { trackId: l.toUpperCase(), style: { dock: 'top' } }])],
    check: (c) => need(captions(c)?.captions.dock === 'top', 'не наверху') },
  { id: 'subs-fix', on: 'subs', only: 'caption', ask: { ru: 'В субтитрах вместо «Айбек» напиши «Айбек Усенов»', ky: 'Субтитрлерде «Айбек» дегендин ордуна «Айбек Усенов» деп жаз', en: 'In the captions write “Aibek Usenov” instead of “Aibek”' },
    solve: (p) => { const i = Object.values(p.seq().items).find((x) => x.kind === 'caption' && /Айбек|Aibek/.test(x.caption.content)); const refs = new Refs(); refs.learn(p.doc, p.id); return [edit('Исправил имя', ['editCaption', { itemId: refs.short(i.id, 'c'), content: i.caption.content.replace('Айбек', 'Айбек Усенов').replace('Aibek', 'Aibek Usenov') }])]; },
    check: (c) => { const l = Object.values(c.now.items).filter((i) => i.kind === 'caption').map((i) => i.caption.content.replace(/\s+/g, ' ')).join(' '); return need(/(Айбек|Aibek) (Усенов|Usenov)/.test(l) && !/(Айбек|Aibek)(?! (Усенов|Usenov))/.test(l), 'имя не исправлено'); } },
];
function yellow(t) { const f = JSON.stringify(t?.captions?.style.fill ?? '').match(/#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i); if (!f) return false; const [r, g, b] = f.slice(1).map((x) => parseInt(x, 16)); return r > 200 && g > 160 && b < 130; }
function gray(i) { return !!i && i.effects.some((e) => e.type === 'bw' || (e.type === 'basic' && e.params.saturation?.value <= -95)); }

/** Клипы, которые просьба не разрешала трогать, но они изменились. Сдвиг вслед за вырезанным правкой не считается. */
export function outside(k, c) {
  if (c.now === c.was) return '';
  const kind = (i) => c.was.tracks[i.trackId]?.kind;
  const may = typeof k.only === 'function' ? k.only : {
    speech: (i) => i.mediaRefId === 'talk' || (i.mediaRefId === 'song' && kind(i) === 'audio'), music: (i) => i.mediaRefId === 'song', video: (i) => kind(i) === 'video', caption: (i) => i.kind === 'caption', picked: (i) => i.id === c.picked,
  }[k.only];
  const flat = (i) => JSON.stringify({ ...i, start: 0 });
  for (const i of Object.values(c.was.items)) { const now = c.now.items[i.id]; if ((!now || flat(now) !== flat(i)) && !may(i) && !(k.music && i.mediaRefId === 'song')) return `тронут лишний клип ${i.mediaRefId ?? i.kind}`; }
  const kinds = (q) => JSON.stringify(Object.values(q.transitions).map((x) => [x.trackId, x.type, x.duration, x.params]));
  if (!k.transitions && kinds(c.was) !== kinds(c.now)) return 'тронуты переходы';
  for (const t of Object.values(c.was.tracks)) if (t.kind !== 'caption' && t.id in c.now.tracks && JSON.stringify(t) !== JSON.stringify(c.now.tracks[t.id]) && k.id !== 'music-off') return 'тронута дорожка';
  if (k.id !== 'vertical' && (c.was.width !== c.now.width || c.was.height !== c.now.height)) return 'изменён размер кадра';
  return '';
}
