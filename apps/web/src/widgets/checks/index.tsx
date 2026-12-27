'use client';

import { checkMontage, type CheckInput, type Problem } from '@editor/checks';
import { compileSequence, measureBalance, measureScene } from '@editor/engine';
import { formatTimecode, type Project } from '@editor/schema';
import { COMMANDS, sequenceEnd } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { op } from '@/entities/document';
import { useSpeech, useTranscripts } from '@/entities/speech';
import { useEditor, useEditorState, useSequence, type EditorSession } from '@/features/editor';
import { Button } from '@/shared/ui';

type Measured = NonNullable<CheckInput['measured']>;

/** Звук и картинка ролика целиком: громкость, пересвет, чёрные и замершие места, музыка против речи. */
async function measure(s: EditorSession, signal: AbortSignal, onProgress: (v: number) => void): Promise<Measured> {
  await s.ready();
  const scene = compileSequence(s.doc.document, s.sequence);
  const roles = (role: string) => Object.values(s.sequence.items).filter((i) => i.audio?.role === role).map((i) => i.id);
  const m = await measureScene({ scene, sources: s.specs(), from: 0, to: sequenceEnd(s.sequence), luts: s.lutTables(), fonts: s.fontBytes(), forceCopy: s.program?.forceCopy ?? false }, { signal, onProgress });
  const balance = await measureBalance(scene, roles('speech'), roles('music'), s.specs(), { signal });
  return { lufs: m.lufs, peakDb: m.peakDb, hot: m.hot, dark: m.dark, frozen: m.frozen, balance };
}

/** Панель «Проверка» (раздел 37): замечания с переходом к месту и исправлением кнопкой. Работает без ИИ. */
export function Checks({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('checks');
  const text = useTranslations('export');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  useEditorState((x) => x.fonts);
  const [measured, setMeasured] = useState<{ sequence: typeof sequence; value: Measured } | null>(null);
  const [work, setWork] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  // Ролик поправили: прежние цифры показываем, но говорим, что они старые.
  const stale = !!measured && measured.sequence !== sequence;
  const same = measured?.sequence.id === sequence.id;
  const { transcripts } = useTranscripts(useSpeech(project.id).data, doc.mediaRefs);
  // Есть расшифровка: видно обрезанные слова и субтитры не к месту.
  const words = useMemo(() => Object.fromEntries(Object.entries(transcripts).map(([id, t]) => [id, t.words])), [transcripts]);
  const problems = useMemo(() => checkMontage({
    doc, sequenceId: sequence.id, missingLetters: (font, x) => s.book?.lacks(font, x) ?? [], words,
    ...(measured && same ? { measured: measured.value } : {}),
  }), [doc, sequence.id, measured, same, s, words]);
  const start = () => {
    const { signal } = (abort.current = new AbortController());
    const about = s.sequence;
    setWork(0);
    setFailed(false);
    measure(s, signal, setWork).then((value) => setMeasured({ sequence: about, value }), (e: unknown) => { if (!signal.aborted) { console.error(e); setFailed(true); } }).finally(() => setWork(null));
  };
  const fix = (list: Problem[], label: string) => s.batch(list.flatMap((p) => p.fix!).map((f) => op(COMMANDS.get(f.id)!, { sequenceId: sequence.id, ...f.args })), label);
  const [shown, setShown] = useState(100);
  return (
    <div className="flex h-full min-h-0 flex-col" data-checks>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="flex-1 text-sm text-muted" role="status">{problems.length ? t('found', { count: problems.length }) : t('clean')}</span>
        {work === null ? <Button onClick={start} disabled={!sequenceEnd(sequence)}>{t(measured && same ? 'measureAgain' : 'measure')}</Button>
          : <><span className="text-sm text-muted tabular-nums">{Math.round(work * 100)}%</span><Button onClick={() => abort.current?.abort()}>{t('stop')}</Button></>}
      </div>
      <p className="px-3 pt-2 text-xs text-muted">{t(failed ? 'failed' : stale ? 'stale' : measured && same ? 'done' : 'hint')}</p>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {problems.slice(0, shown).map((p, n) => (
          <li key={`${p.key}${p.itemId ?? ''}${p.at ?? ''}${n}`} data-rule={p.rule} className="flex items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-raised">
            <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${p.strict === 'stop' ? 'bg-bad' : 'bg-accent'}`} aria-hidden />
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { if (p.at !== undefined) s.seek(p.at); if (p.itemId) s.select([p.itemId]); }}>
              {text(`checks.${p.key}`, p.values)}
              {p.at !== undefined && <span className="ml-2 text-xs text-muted tabular-nums">{formatTimecode(p.at, sequence.fps)}</span>}
            </button>
            {p.fix && !readOnly && !(stale && p.rule === 'CH-08') && <Button variant="quiet" onClick={() => fix([p], t('fixLabel', { what: text(`checks.${p.key}`, p.values) }))}>{t('fix')}</Button>}
          </li>
        ))}
        {problems.length > shown && <li className="p-2"><Button variant="quiet" onClick={() => setShown(shown + 200)}>{t('more', { count: problems.length - shown })}</Button></li>}
      </ul>
    </div>
  );
}
