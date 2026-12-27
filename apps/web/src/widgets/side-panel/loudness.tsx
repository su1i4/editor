'use client';

import type { Levels } from '@editor/engine';
import { toDb } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useEditor } from '@/features/editor';

/** Громкость того, что звучит (AU-08). Общая и пик копятся, пока их не сбросят. */
export function Loudness() {
  const t = useTranslations('look');
  const s = useEditor();
  const [now, setNow] = useState<Levels | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(s.program?.mixer.meters.read() ?? null), 100);
    return () => clearInterval(timer);
  }, [s]);
  const text = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toFixed(1).replace('-', '−'));
  const peak = now?.truePeak ? toDb(now.truePeak) : null;
  return (
    <dl className="grid grid-cols-[repeat(4,minmax(0,1fr))_auto] items-end gap-2 border-t border-line px-3 py-2 text-xs text-muted">
      {([['momentary', now?.momentary], ['short', now?.short], ['integrated', now?.integrated]] as const).map(([k, v]) => (
        <div key={k}><dt className="truncate">{t(`meters.${k}`)}</dt><dd className="text-base text-text tabular-nums">{text(v)} <span className="text-xs text-muted">LUFS</span></dd></div>
      ))}
      <div><dt className="truncate">{t('meters.truePeak')}</dt><dd className={`text-base tabular-nums ${peak !== null && peak > -1 ? 'text-bad' : 'text-text'}`}>{text(peak)} <span className="text-xs text-muted">dBTP</span></dd></div>
      <button type="button" onClick={() => { s.program?.mixer.meters.reset(); setNow(null); }} className="rounded px-2 py-1 hover:bg-raised hover:text-text">{t('meters.reset')}</button>
    </dl>
  );
}
