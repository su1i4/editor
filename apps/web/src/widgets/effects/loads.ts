import { measureEffects } from '@editor/engine';
import { EFFECT_TYPES } from '@editor/schema';
import { useEffect, useState } from 'react';
import { useEditor, useEditorState } from '@/features/editor';

type Loads = Partial<Record<string, number>>;
const STORE = 'effect-loads';
let known: Loads | null = null;
let tried = false;
/** Замер годится, пока не сменились видеокарта и набор эффектов. */
const read = (device: string): Loads | null => {
  try {
    const x = JSON.parse(localStorage.getItem(STORE) ?? 'null') as { device: string; count: number; ms: Loads } | null;
    return x && x.device === device && x.count === EFFECT_TYPES.length ? x.ms : null;
  } catch { return null; }
};

/** Метки нагрузки (FX-04). Меряем один раз на устройстве, когда человек открыл эффекты и ничего не играет. */
export function useLoads(): Loads | null {
  const s = useEditor();
  const playing = useEditorState((x) => x.playing.program || x.playing.source || !!x.vision);
  const [loads, setLoads] = useState(known);
  useEffect(() => {
    if (known || tried || playing) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const info = s.program?.info?.adapter;
      if (!info) return;
      const device = [info.vendor, info.architecture, info.description].join('/');
      known = read(device);
      if (!known) {
        try {
          const ms = await measureEffects(s.program!.forceCopy, abort.signal);
          known = ms;
          try { localStorage.setItem(STORE, JSON.stringify({ device, count: EFFECT_TYPES.length, ms })); } catch { /* без хранилища померим в другой раз */ }
        } catch { if (!abort.signal.aborted) tried = true; return; }
      }
      setLoads(known);
    }, 2500);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [playing, s]);
  return loads;
}
