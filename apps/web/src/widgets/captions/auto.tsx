'use client';

import { captionRules, safeZone, type CaptionRules } from '@editor/checks';
import { defaultCaptionStyle, type Project, type SpeechLanguage } from '@editor/schema';
import { captionsFrom, keywordsOf, saidOn } from '@editor/speech';
import { addCaptionTrack, removeItems, removeTrack } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { op, type BatchOp } from '@/entities/document';
import { useSpeech, useTranscripts } from '@/entities/speech';
import { useEditor, useSequence } from '@/features/editor';
import { SpeechJobs, TranscribeDialog, useSpeakable } from '@/features/speech';
import { Button, Dialog, SelectField } from '@/shared/ui';
import { RuleFields } from './rule-fields';

type Props = { project: Project; open: boolean; onClose: () => void; onMade: (trackId: string) => void };

/** TX-20. Субтитры из расшифровки. Нет расшифровки: сначала предлагаем её сделать. */
export function AutoCaptions({ project, open, onClose, onMade }: Props) {
  const t = useTranslations('titles');
  return <Dialog open={open} title={t('autoCaptions')} onClose={onClose}><Form project={project} onClose={onClose} onMade={onMade} /></Dialog>;
}

function Form({ project, onClose, onMade }: Omit<Props, 'open'>) {
  const t = useTranslations('titles');
  const text = useTranslations('transcript');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const speech = useSpeech(project.id);
  const { transcripts } = useTranscripts(speech.data, doc.mediaRefs);
  const all = useSpeakable(project, doc.mediaRefs);
  const words = useMemo(() => saidOn(sequence, transcripts), [sequence, transcripts]);
  const missing = useMemo(() => { const used = new Set(Object.values(sequence.items).map((i) => i.mediaRefId)); return all.filter((r) => used.has(r.id) && !transcripts[r.id]); }, [all, sequence.items, transcripts]);
  const [ask, setAsk] = useState(false);
  const old = sequence.trackOrder.map((x) => sequence.tracks[x]!).filter((x) => x.kind === 'caption');
  const tall = sequence.width < sequence.height;
  const [size, setSize] = useState(tall ? 3 : 0);
  const [rules, setRules] = useState<CaptionRules>(old[0]?.captions?.rules ?? captionRules(sequence));
  const [active, setActive] = useState(tall);
  const [keys, setKeys] = useState(false);
  const [voices, setVoices] = useState(false);
  // Какого языка в ролике больше, такая и дорожка.
  const language = useMemo((): SpeechLanguage => {
    const n = { ru: 0, ky: 0, en: 0 };
    for (const w of words) n[transcripts[w.mediaRefId]!.language]++;
    return (['ru', 'ky', 'en'] as const).reduce((a, b) => (n[b] > n[a] ? b : a));
  }, [words, transcripts]);
  const same = old.find((x) => x.language === language);
  const [replace, setReplace] = useState(true);
  const cues = useMemo(() => (words.length ? captionsFrom(words, { rules, step: s.step, maxWords: size }) : []), [words, rules, s, size]);
  const make = () => {
    const ops: BatchOp[] = [];
    if (same && replace) {
      if (same.locked) return s.inform('reason.LOCKED');
      const own = Object.values(sequence.items).filter((i) => i.trackId === same.id).map((i) => i.id);
      if (own.length) ops.push(op(removeItems, { sequenceId: sequence.id, ids: own, ripple: false }));
      ops.push(op(removeTrack, { sequenceId: sequence.id, trackId: same.id }));
    }
    const look = old[0]?.captions ?? defaultCaptionStyle();
    const zone = safeZone(sequence);
    const nameOf = (w: (typeof cues)[number]) => { const first = words.find((x) => x.from >= w.start + w.words[0]![0] - 1); return first ? (doc.mediaRefs[first.mediaRefId]?.voices?.[w.speaker] || text('voice', { n: w.speaker + 1 })) : undefined; };
    ops.push(op(addCaptionTrack, {
      sequenceId: sequence.id, language, name: language.toUpperCase(),
      style: {
        rules, ...(old.length ? {} : { margin: Math.max(look.margin, look.dock === 'top' ? zone.top : zone.bottom), style: { ...look.style, size: tall ? 4 : look.style.size } }),
        ...(active && !look.active ? { active: { color: '#ffd54a', box: null, scale: tall ? 1.1 : 1 } } : {}), ...(keys && !look.keywords ? { keywords: { color: '#ffd54a', weight: 900 } } : {}),
      },
      cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.text, words: c.words, ...(voices ? { speaker: nameOf(c) } : {}), ...(keys ? { keys: keywordsOf(c.text) } : {}) })),
    }));
    const before = new Set(Object.keys(sequence.tracks));
    if (!s.batch(ops, t('autoDone', { count: cues.length }))) return;
    onMade(Object.keys(s.sequence.tracks).find((x) => !before.has(x)) ?? '');
    onClose();
  };
  const box = (label: string, on: boolean, set: (v: boolean) => void) => <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="size-4 accent-accent" />{label}</label>;
  return (
    <div className="grid gap-4" data-auto>
      {missing.length > 0 && (
        <div className="grid gap-2 rounded-md border border-line bg-bg p-3 text-sm">
          <p>{t('autoMissing', { count: missing.length })}</p>
          <SpeechJobs project={project} refs={doc.mediaRefs} readOnly={false} />
          <Button className="justify-self-start" onClick={() => setAsk(true)}>{text('transcribe')}</Button>
        </div>
      )}
      {!words.length && !missing.length && <p className="text-muted">{text(all.length ? 'noWords' : 'noMedia')}</p>}
      {words.length > 0 && (
        <>
          <SelectField label={t('autoSize')} value={size} onChange={(e) => setSize(Number(e.target.value))}>{[0, 1, 2, 3, 5].map((n) => <option key={n} value={n}>{n ? t('autoWords', { n }) : t('autoPhrases')}</option>)}</SelectField>
          <div className="grid gap-2">
            {box(t('activeWord'), active, setActive)}
            {box(t('autoKeywords'), keys, setKeys)}
            {words.some((w) => w.speaker > 0) && box(t('autoSpeakers'), voices, setVoices)}
            {same && box(t('autoReplace', { name: same.name }), replace, setReplace)}
          </div>
          <details><summary className="cursor-pointer text-sm text-muted">{t('rules')}</summary><div className="grid gap-1.5 pt-2"><RuleFields rules={rules} readOnly={false} put={setRules} /></div></details>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="mr-auto text-sm text-muted">{words.length > 0 && t('autoCount', { count: cues.length })}</p>
        <Button onClick={onClose}>{text('close')}</Button>
        <Button variant="primary" disabled={!cues.length} onClick={make}>{t('autoMake')}</Button>
      </div>
      <TranscribeDialog project={project} files={missing} all={all} open={ask} onClose={() => setAsk(false)} />
    </div>
  );
}
