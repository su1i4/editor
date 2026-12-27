import { SOUND_TRANSITIONS, transitionDef, VIDEO_TRANSITIONS, type TransitionType } from '@editor/schema';

/** Переход по умолчанию и привычный ответ на нехватку материала. Живут в этом браузере. */
export type TransitionPrefs = { video: TransitionType; sound: TransitionType; seconds: number; missing: 'ask' | 'repeat' | 'trim' };
const KEY = 'transitions';
const START: TransitionPrefs = { video: 'cross', sound: 'constantPower', seconds: 1, missing: 'ask' };
let memory: TransitionPrefs | null = null;

export function transitionPrefs(): TransitionPrefs {
  if (memory) return memory;
  try {
    const x = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    memory = {
      video: VIDEO_TRANSITIONS.includes(x.video) ? x.video : START.video, sound: SOUND_TRANSITIONS.includes(x.sound) ? x.sound : START.sound,
      seconds: x.seconds > 0 && x.seconds <= 30 ? x.seconds : START.seconds, missing: ['ask', 'repeat', 'trim'].includes(x.missing) ? x.missing : START.missing,
    };
  } catch {
    memory = START;
  }
  return memory;
}
export function savePrefs(patch: Partial<TransitionPrefs>): void {
  memory = { ...transitionPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // без хранилища помним до закрытия вкладки
  }
}
export const isSound = (type: string): boolean => transitionDef(type)?.group === 'sound';
