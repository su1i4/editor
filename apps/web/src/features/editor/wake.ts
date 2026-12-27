import type { Player } from '@editor/engine';

const STORE = 'soundIcon';
/** Chrome хранит собранный шейдер до своего обновления, поэтому хватает одного раза на версию. */
const version = () => /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? null;

/** При первом щелчке или клавише заранее включает значок звука на вкладке. Зачем, написано у AudioMixer.wake. */
export function wakeOnGesture(player: Player): () => void {
  const now = version();
  try {
    if (!now || localStorage.getItem(STORE) === now) return () => {};
  } catch {
    if (!now) return () => {};
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = () => { for (const e of ['pointerdown', 'keydown'] as const) removeEventListener(e, on, true); };
  const on = () => {
    off();
    // Если человек сразу нажал «Играть», значок включит сам ролик.
    timer = setTimeout(() => {
      if (player.playing) return;
      player.mixer.wake().then(() => { try { localStorage.setItem(STORE, now); } catch { /* без хранилища повторим в следующий раз */ } }, () => {});
    }, 150);
  };
  for (const e of ['pointerdown', 'keydown'] as const) addEventListener(e, on, true);
  return () => { off(); clearTimeout(timer); };
}
