'use client';

import { CHANNEL_MODES, FADE_SHAPES, fromDb, ROLE_KNOBS, ROLE_TARGET, SOUND_ROLES, toDb, type FadeShape, type Item, type SoundRole, type Tick } from '@editor/schema';
import { replaceClip, setFade, setRole, setRoleKnob, setSound } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { clearBeats, duckUnderSpeech, markBeats, NORMALIZE, normalize, useEditor, useSequence, type Listen } from '@/features/editor';
import { Button } from '@/shared/ui';
import { NumberField, Slider } from './controls';
import { Property, type Keys } from './property';
import { Num, Row } from './style';

const SELECT = 'h-7 min-w-0 rounded bg-raised px-1';
export function SoundFields({ item, t: now, keys, readOnly }: { item: Item; t: Tick; keys: Keys; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { doc } = useSequence();
  const [busy, setBusy] = useState(false);
  const audio = item.audio!;
  const ids = [...new Set([item.id, ...[...s.state.selection].filter((i) => s.sequence.items[i]?.audio)])];
  const row = { item, t: now, keys, readOnly };
  const base = { cancel: () => void s.settle(null), readOnly };
  const run = (how: 'peak' | 'lufs', target: number) => { setBusy(true); void normalize(s, ids, how, target).catch((e) => { console.error(e); s.inform('measureFailed'); }).finally(() => setBusy(false)); };
  const ref = doc.mediaRefs[item.mediaRefId ?? ''];
  const takes = ref?.take ? Object.values(doc.mediaRefs).filter((r) => r.take?.group === ref.take!.group).sort((a, b) => a.take!.n - b.take!.n) : [];
  const fade = (edge: 'in' | 'out') => {
    const [length, shape] = edge === 'in' ? [audio.fadeIn, audio.fadeInShape] : [audio.fadeOut, audio.fadeOutShape];
    const label = t(edge === 'in' ? 'fadeIn' : 'fadeOut');
    return (
      <div className="grid gap-1">
        <Num {...base} label={label} value={length / 240_000} set={(v, done) => { const args = { ids, edge, duration: Math.round(v * 240_000) }; if (done) s.settle(setFade, args); else s.tweak(setFade, args); }} min={0} max={item.duration / 240_000} step={0.05} unit={t('sec')} slider={[0, Math.min(5, item.duration / 240_000)]} />
        {length > 0 && (
          <Row label={t('fadeShape')}>
            {FADE_SHAPES.map((k) => (
              <button key={k} type="button" title={t(`fadeShapes.${k}`)} aria-label={`${label}: ${t(`fadeShapes.${k}`)}`} aria-pressed={(shape ?? 'linear') === k} disabled={readOnly} onClick={() => s.run(setFade, { ids, edge, shape: k as FadeShape })} className="grid h-7 w-9 place-items-center rounded text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-accent">
                <svg viewBox="0 0 20 14" className={`h-3.5 fill-none stroke-current stroke-[1.500] ${edge === 'out' ? '-scale-x-100' : ''}`} aria-hidden><path d={{ linear: 'M1 13L19 1', power: 'M1 13C4 5 9 1 19 1', smooth: 'M1 13C10 13 10 1 19 1' }[k]} /></svg>
              </button>
            ))}
          </Row>
        )}
      </div>
    );
  };
  return (
    <>
      <Property {...row} path={['audio', 'gain']} label={t('volume')}>
        {(v, edit) => {
          const f = { ...edit, value: Math.max(-60, Math.round(toDb(v as number) * 10) / 10), min: -60, max: 24, step: 0.1, onDrag: (x: number) => edit.onDrag(x <= -60 ? 0 : fromDb(x)), onCommit: (x: number) => edit.onCommit(x <= -60 ? 0 : fromDb(x)) };
          return <><NumberField {...f} digits={1} unit={t('db')} /><Slider {...f} max={12} /></>;
        }}
      </Property>
      <Property {...row} path={['audio', 'pan']} label={t('pan')}>
        {(v, edit) => {
          const f = { ...edit, value: Math.round((v as number) * 100), min: -100, max: 100, step: 1, onDrag: (x: number) => edit.onDrag(x / 100), onCommit: (x: number) => edit.onCommit(x / 100) };
          return <><NumberField {...f} digits={0} /><Slider {...f} /></>;
        }}
      </Property>
      {!readOnly && (
        <Row label={t('normalize')}>
          <select aria-label={t('normalize')} value="" disabled={busy} onChange={(e) => { const [how, target] = e.target.value.split(':'); if (target) run(how as 'peak', Number(target)); }} className={SELECT}>
            <option value="">{t(busy ? 'measuring' : 'normalizePick')}</option>
            {NORMALIZE.peak.map((x) => <option key={`p${x}`} value={`peak:${x}`}>{t('toPeak', { value: x })}</option>)}
            {NORMALIZE.lufs.map((x) => <option key={`l${x}`} value={`lufs:${x}`}>{t('toLufs', { value: x })}</option>)}
          </select>
        </Row>
      )}
      <RoleFields item={item} ids={ids} normalizing={busy} toTarget={(v) => run('lufs', v)} readOnly={readOnly} />
      {fade('in')}
      {fade('out')}
      <Row label={t('channels')}><select aria-label={t('channels')} value={audio.channels ?? 'stereo'} disabled={readOnly} onChange={(e) => s.run(setSound, { ids, channels: e.target.value as 'mono' })} className={SELECT}>{CHANNEL_MODES.map((m) => <option key={m} value={m}>{t(`channelModes.${m}`)}</option>)}</select></Row>
      <Num {...base} label={t('pitch')} value={audio.pitch ?? 0} set={(pitch, done) => { if (done) s.settle(setSound, { ids, pitch }); else s.tweak(setSound, { ids, pitch }); }} min={-24} max={24} step={0.1} slider={[-12, 12]} />
      {takes.length > 1 && (
        <Row label={t('take')}>
          <select aria-label={t('take')} value={ref!.id} disabled={readOnly} onChange={(e) => {
            const [from, to] = [ref!.take!, doc.mediaRefs[e.target.value]!.take!];
            // Каждый дубль писали с того же места, но его файл начинается чуть раньше или позже.
            s.run(replaceClip, { ids: [item.id], mediaRefId: e.target.value, sourceIn: Math.max(0, item.sourceIn - from.head + to.head + from.at - to.at) });
          }} className={SELECT}>{takes.map((r) => <option key={r.id} value={r.id}>{t('takeN', { n: r.take!.n })}</option>)}</select>
        </Row>
      )}
    </>
  );
}

/** Умный звук (AU-20…23): тип клипа, ручки под него, приглушение под речь и удары музыки. */
function RoleFields({ item, ids, normalizing, toTarget, readOnly }: { item: Item; ids: string[]; normalizing: boolean; toTarget: (lufs: number) => void; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { sequence } = useSequence();
  const role = item.audio!.role;
  const [duck, setDuck] = useState({ depth: 12, attack: 0.2, release: 0.6 });
  const [work, setWork] = useState<{ share: number; stop: () => void } | null>(null);
  const live = useRef(work);
  live.current = work;
  useEffect(() => () => live.current?.stop(), []);
  const listen = (f: (how: Listen) => Promise<void>) => {
    const abort = new AbortController();
    const stop = () => abort.abort();
    setWork({ share: 0, stop });
    void f({ signal: abort.signal, onProgress: (share) => setWork({ share, stop }) }).catch((e: unknown) => { if (!abort.signal.aborted) { console.error(e); s.inform('measureFailed'); } }).finally(() => setWork(null));
  };
  const beats = Object.values(sequence.markers).some((m) => m.kind === 'beat');
  const base = { cancel: () => {}, readOnly };
  return (
    <>
      <Row label={t('role')}>
        <select aria-label={t('role')} value={role ?? ''} disabled={readOnly} onChange={(e) => s.run(setRole, { ids, role: (e.target.value || null) as SoundRole | null })} className={SELECT}><option value="">{t('roles.none')}</option>{SOUND_ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}</select>
        {role && !readOnly && <Button disabled={normalizing} onClick={() => toTarget(ROLE_TARGET[role])}>{t('toLufs', { value: ROLE_TARGET[role] })}</Button>}
      </Row>
      {role && ROLE_KNOBS[role].map((k) => {
        const now = item.effects.find((e) => e.type === k.type && e.enabled)?.params[k.param]?.value;
        // Частота ощущается по октавам, остальное ровно.
        const log = k.param === 'freq';
        const share = typeof now !== 'number' ? 0 : log ? Math.log(now / k.from) / Math.log(k.to / k.from) : (now - k.from) / (k.to - k.from);
        const value = (x: number) => (log ? k.from * (k.to / k.from) ** (x / 100) : k.from + ((k.to - k.from) * x) / 100);
        const args = (x: number) => ({ ids, type: k.type, param: k.param, value: value(x) });
        const f = { label: t(`knobs.${k.knob}`), disabled: readOnly, value: Math.round(Math.min(1, Math.max(0, share)) * 100), min: 0, max: 100, step: 1, onDrag: (x: number) => s.tweak(setRoleKnob, args(x)), onCommit: (x: number) => void s.settle(setRoleKnob, args(x)) };
        return <Row key={k.knob} label={t(`knobs.${k.knob}`)}><NumberField {...f} digits={0} unit="%" onCancel={() => void s.settle(null)} /><Slider {...f} /></Row>;
      })}
      {(role === 'music' || role === 'ambience') && !readOnly && (
        <div className="grid gap-1 rounded border border-line p-2">
          <Num {...base} label={t('duck.depth')} value={duck.depth} set={(depth) => setDuck((d) => ({ ...d, depth }))} min={0} max={40} step={1} unit={t('db')} slider={[0, 30]} />
          <Num {...base} label={t('duck.attack')} value={duck.attack} set={(attack) => setDuck((d) => ({ ...d, attack }))} min={0} max={3} step={0.05} unit={t('sec')} slider={[0, 2]} />
          <Num {...base} label={t('duck.release')} value={duck.release} set={(release) => setDuck((d) => ({ ...d, release }))} min={0} max={5} step={0.05} unit={t('sec')} slider={[0, 3]} />
          {work ? (
            <div className="flex items-center gap-2" data-listen><div role="progressbar" aria-label={t('listening')} aria-valuenow={Math.round(work.share * 100)} aria-valuemin={0} aria-valuemax={100} className="h-1.5 flex-1 overflow-hidden rounded bg-raised"><div className="h-full bg-accent" style={{ width: `${work.share * 100}%` }} /></div><Button onClick={work.stop}>{t('vision.stop')}</Button></div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => listen((how) => duckUnderSpeech(s, ids, { depth: duck.depth, attack: Math.round(duck.attack * 240_000), release: Math.round(duck.release * 240_000) }, how))}>{t('duck.go')}</Button>
              {role === 'music' && <Button onClick={() => listen((how) => markBeats(s, ids, how))}>{t('beats.find')}</Button>}
              {role === 'music' && beats && <Button onClick={() => clearBeats(s)}>{t('beats.clear')}</Button>}
            </div>
          )}
        </div>
      )}
    </>
  );
}
