'use client';

import { formatTimecode } from '@editor/schema';
import { pasteAttributes, putMarker, removeMarker, setGain, setSpeed, usedOf } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { useFuture, usePast } from '@/entities/document';
import { HOTKEYS, keyLabel, NORMALIZE, normalize, useEditor, useEditorState, savePrefs, type EditorState, type KeyGroup } from '@/features/editor';
import { Button, Dialog, SelectField, TextField } from '@/shared/ui';

const GROUPS: KeyGroup[] = ['play', 'marks', 'edit', 'tools', 'view'];
const COLORS = ['amber', 'red', 'green', 'blue', 'violet'];

export function EditorDialogs() {
  const t = useTranslations('editor');
  const s = useEditor();
  const any = useEditorState((x) => x.dialog);
  // Окна экспорта живут в своём виджете.
  const d = any?.kind === 'export' || any?.kind === 'exports' ? null : any;
  const close = () => s.ui.setState({ dialog: null });
  const title = d && { mismatch: t('mismatch.title'), marker: t('marker.title'), speed: t('speed.title'), gain: t('gain.title'), keys: t('keys.keys'), history: t('history'), attributes: t('attributes.title'), handles: t('handles.title') }[d.kind];
  return (
    <Dialog open={d !== null} title={title ?? ''} onClose={() => d && close()} wide={d?.kind === 'keys'}>
      {d?.kind === 'mismatch' && (
        <div className="grid gap-4">
          <p>{t('mismatch.text', { source: formatTimecode(d.source, s.sequence.fps), room: formatTimecode(d.sequence, s.sequence.fps) })}</p>
          {(['speed', 'trimEnd', 'trimStart'] as const).map((k) => (
            <Button key={k} autoFocus={k === 'trimEnd'} variant={k === 'trimEnd' ? 'primary' : 'plain'} onClick={() => { close(); s.insertSource(d.mode, k); }}>
              {k === 'speed' ? t('mismatch.speed', { percent: Math.round((d.source / d.sequence) * 100) }) : t(`mismatch.${k}`)}
            </Button>
          ))}
        </div>
      )}
      {d?.kind === 'marker' && <MarkerForm key={d.id} id={d.id} close={close} />}
      {d?.kind === 'speed' && <SpeedForm close={close} />}
      {d?.kind === 'gain' && <GainForm close={close} />}
      {d?.kind === 'handles' && <Handles ask={d} close={close} />}
      {d?.kind === 'attributes' && <Attributes close={close} />}
      {d?.kind === 'history' && <History />}
      {d?.kind === 'keys' && (
        <div className="grid max-h-[65vh] pr-3 outline-none gap-x-10 gap-y-6 overflow-y-auto sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g} className="grid content-start gap-1.5">
              <h3 className="font-medium">{t(`groups.${g}`)}</h3>
              {HOTKEYS.filter((h) => h.group === g).map((h) => (
                <p key={h.id} className="flex justify-between gap-4 text-sm">
                  <span className="text-muted">{h.id.startsWith('tool.') ? t(`tools.${h.id.slice(5)}`) : t(`keys.${h.id}`)}</span>
                  <kbd className="shrink-0 font-sans">{keyLabel(h.keys[0]!)}</kbd>
                </p>
              ))}
            </section>
          ))}
        </div>
      )}
      {(d?.kind === 'history' || d?.kind === 'keys') && <Button autoFocus className="mt-5" onClick={close}>{t('close')}</Button>}
    </Dialog>
  );
}

/** Раздел 10.3: за краем клипа нет материала. Ответ можно запомнить. */
function Handles({ ask, close }: { ask: Extract<NonNullable<EditorState['dialog']>, { kind: 'handles' }>; close: () => void }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const [keep, setKeep] = useState(false);
  const go = (missing: 'repeat' | 'trim') => {
    if (keep) savePrefs({ missing });
    close();
    s.applyTransition(ask.type, ask.cuts, { missing, seconds: ask.seconds });
  };
  return (
    <div className="grid gap-4">
      <p>{t('handles.text')}</p>
      {(['repeat', 'trim'] as const).map((k) => (
        <button key={k} type="button" autoFocus={k === 'repeat'} onClick={() => go(k)} className="grid gap-1 rounded-md border border-line p-3 text-left hover:border-accent">
          <span className="font-medium">{t(`handles.${k}`)}</span><span className="text-sm text-muted">{t(`handles.${k}Hint`)}</span>
        </button>
      ))}
      <label className="flex items-center gap-2"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="size-4 accent-accent" />{t('handles.keep')}</label>
    </div>
  );
}

/** TL-36: что именно перенести со скопированного клипа. */
function Attributes({ close }: { close: () => void }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const from = s.copied;
  if (!from) return null;
  const all = (['motion', 'opacity', 'style', 'effects', 'masks', 'audio'] as const).filter((k) => k !== 'style' || from.graphic);
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      const f = fields(e);
      const what = all.filter((k) => f[k] === 'on');
      if (what.length && s.run(pasteAttributes, { ids: [...s.state.selection], from, what })) close();
    }}>
      {all.map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" name={k} defaultChecked={k === 'audio' ? !!from.audio : !from.audio && k !== 'masks'} className="size-4 accent-accent" />{t(`attributes.${k}`)}</label>)}
      <Actions close={close} />
    </form>
  );
}

const Actions = ({ close, extra }: { close: () => void; extra?: React.ReactNode }) => {
  const app = useTranslations('app');
  return <div className="flex justify-end gap-2">{extra}<Button onClick={close}>{app('cancel')}</Button><Button type="submit" variant="primary">{app('save')}</Button></div>;
};
const fields = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; };

function MarkerForm({ id, close }: { id: string; close: () => void }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const m = s.sequence.markers[id];
  if (!m) return null;
  return (
    <form className="grid gap-5" onSubmit={(e) => {
      const f = fields(e);
      if (s.run(putMarker, { marker: { ...m, name: f.name!.trim(), note: f.note!, color: f.color!, kind: f.kind as typeof m.kind } })) close();
    }}>
      <TextField label={t('marker.name')} name="name" defaultValue={m.name} maxLength={200} autoFocus />
      <TextField label={t('marker.note')} name="note" defaultValue={m.note} maxLength={5000} />
      <SelectField label={t('marker.kind')} name="kind" defaultValue={m.kind}>{(['note', 'task', 'chapter', 'beat'] as const).map((k) => <option key={k} value={k}>{t(`marker.kinds.${k}`)}</option>)}</SelectField>
      <SelectField label={t('marker.color')} name="color" defaultValue={m.color}>{COLORS.map((c) => <option key={c} value={c}>{t(`marker.colors.${c}`)}</option>)}</SelectField>
      <Actions close={close} extra={<Button variant="danger" className="mr-auto" onClick={() => { if (s.run(removeMarker, { id })) close(); }}>{t('marker.remove')}</Button>} />
    </form>
  );
}

function SpeedForm({ close }: { close: () => void }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const first = s.selected().find((i) => i.kind === 'media' && usedOf(i) > 0);
  const now = first ? usedOf(first) / first.duration : 1;
  const [bad, setBad] = useState(false);
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const f = fields(e);
      const speed = Number(f.speed!.replace(',', '.').replace('%', '')) / 100;
      const ok = speed >= 0.01 && speed <= 100;
      setBad(!ok);
      if (ok && s.run(setSpeed, { ids: [...s.state.selection], speed, ripple: f.ripple === 'on' })) close();
    }}>
      <TextField label={t('speed.label')} name="speed" inputMode="decimal" defaultValue={String(Math.round(now * 10000) / 100)} hint={t('speed.hint')} invalid={bad} autoFocus onFocus={(e) => e.target.select()} />
      <label className="flex items-center gap-2"><input type="checkbox" name="ripple" defaultChecked className="size-4 accent-accent" />{t('speed.ripple')}</label>
      <Actions close={close} />
    </form>
  );
}

/** Громкость человек считает в децибелах, документ хранит множитель. */
function GainForm({ close }: { close: () => void }) {
  const t = useTranslations('editor');
  const s = useEditor();
  const now = s.selected().find((i) => i.audio)?.audio?.gain.value ?? 1;
  const [busy, setBusy] = useState(false);
  const go = (how: 'peak' | 'lufs', target: number) => { setBusy(true); void normalize(s, [...s.state.selection], how, target).then(close, (e) => { console.error(e); s.inform('measureFailed'); setBusy(false); }); };
  const [bad, setBad] = useState(false);
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      const text = fields(e).gain!.trim().replace(',', '.').replace('−', '-');
      const db = text === '' ? NaN : Number(text);
      const ok = db >= -96 && db <= 24;
      setBad(!ok);
      if (ok && s.run(setGain, { ids: [...s.state.selection], gain: db <= -96 ? 0 : 10 ** (db / 20) })) close();
    }}>
      <TextField label={t('gain.label')} name="gain" inputMode="decimal" defaultValue={now ? String(Math.round(200 * Math.log10(now)) / 10) : '-96'} hint={t('gain.hint')} invalid={bad} autoFocus onFocus={(e) => e.target.select()} />
      <fieldset className="grid gap-2" disabled={busy}>
        <legend className="pb-1 text-sm text-muted">{t(busy ? 'gain.measuring' : 'gain.normalize')}</legend>
        <div className="flex flex-wrap gap-1.5">
          {NORMALIZE.peak.map((x) => <Button key={`p${x}`} onClick={() => go('peak', x)}>{t('gain.peak', { value: x })}</Button>)}
          {NORMALIZE.lufs.map((x) => <Button key={`l${x}`} onClick={() => go('lufs', x)}>{t('gain.lufs', { value: x })}</Button>)}
        </div>
      </fieldset>
      <Actions close={close} />
    </form>
  );
}

function History() {
  const t = useTranslations('editor');
  const s = useEditor();
  const past = usePast(s.doc);
  const future = useFuture(s.doc);
  const list = [...past.map((e, i) => ({ e, steps: i - past.length + 1 })), ...[...future].reverse().map((e, i) => ({ e, steps: i + 1 }))];
  const go = (steps: number) => { for (let i = 0; i < Math.abs(steps); i++) s.travel(steps < 0 ? 'undo' : 'redo'); };
  return (
    <ol className="max-h-[55vh] overflow-y-auto">
      <li><button type="button" className="w-full rounded px-2 py-1.5 text-left hover:bg-raised" onClick={() => go(-past.length)}>{t('historyStart')}</button></li>
      {list.map(({ e, steps }) => (
        <li key={e.id}>
          <button type="button" aria-current={steps === 0 || undefined} onClick={() => go(steps)} className={`w-full rounded px-2 py-1.5 text-left hover:bg-raised aria-[current]:bg-raised ${steps > 0 ? 'text-muted' : ''}`}>{e.label ?? t(`commands.${e.command.split('.')[1]}`)}</button>
        </li>
      ))}
    </ol>
  );
}
