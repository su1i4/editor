'use client';

import type { StripParam } from '@editor/engine';
import { AUTOMATION_MODES, effectDef, fromDb, SOUND_EFFECT_TYPES, SOUND_EFFECTS, SOUND_GROUPS, toDb, valueAt, type AutomationMode, type Bus, type Effect, type Sequence, type Strip } from '@editor/schema';
import { addBus, MASTER_STRIP, newEffect, removeBus, setAutomation, setLayout, setRoute, setSend, setStrip, setStripEffects, stripOf, stripParam, STRIP_PARAMS, updateBus, updateTrack, writeStrip } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useEditor, useEditorState, useSequence } from '@/features/editor';
import { Button } from '@/shared/ui';
import { NumberField, Slider } from '../inspector/controls';
import { ParamField } from '../inspector/property';
import { Row } from '../inspector/style';

const SELECT = 'h-7 min-w-0 rounded bg-raised px-1 text-sm disabled:opacity-50';
const LOW = -60;
/** Ход ручки: сверху +12 дБ, около нуля точнее, внизу тишина. */
const toGain = (x: number) => (x <= 0.02 ? 0 : 4 * x ** 3);
const toPlace = (g: number) => Math.cbrt(Math.min(4, g) / 4);

/** Микшер (AU-05): полоса на каждую звуковую дорожку, субмиксы и мастер. Снизу подробности выбранной полосы. */
export function Mixer({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations('mixer');
  const s = useEditor();
  const { sequence: q } = useSequence();
  const [picked, setPicked] = useState<string>(MASTER_STRIP);
  const chosen = stripOf(q, picked) ? picked : MASTER_STRIP;
  const tracks = q.trackOrder.map((x) => q.tracks[x]!).filter((x) => x.kind === 'audio');
  const buses = Object.values(q.buses ?? {});
  const strips = [...tracks.map((x) => ({ id: x.id, name: x.name, kind: 'track' as const, muted: x.muted, solo: x.solo, locked: x.locked })), ...buses.map((x) => ({ id: x.id, name: x.name, kind: 'bus' as const, muted: x.muted, solo: false, locked: false })), { id: MASTER_STRIP, name: t('master'), kind: 'master' as const, muted: false, solo: false, locked: false }];
  return (
    <div data-mixer className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <select aria-label={t('layout')} value={q.audio.layout} disabled={readOnly} onChange={(e) => s.run(setLayout, { layout: e.target.value as 'stereo' })} className={SELECT}><option value="stereo">{t('stereo')}</option><option value="5.1">5.1</option></select>
        {!readOnly && <Button onClick={() => s.run(addBus, { name: t('busName', { n: buses.length + 1 }) })}>{t('addBus')}</Button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex gap-px overflow-x-auto border-b border-line bg-line">
          {strips.map((x) => <Column key={x.id} {...x} sequence={q} chosen={x.id === chosen} pick={() => setPicked(x.id)} readOnly={readOnly || x.locked} />)}
          <div className="flex-1 bg-panel" />
        </div>
        <Details key={chosen} id={chosen} name={strips.find((x) => x.id === chosen)!.name} sequence={q} readOnly={readOnly || !!strips.find((x) => x.id === chosen)!.locked} />
      </div>
    </div>
  );
}

/** Значение ручки: пока ведут, своё, на ключах вместе с игрой, иначе из проекта. */
function useKnob(id: string, strip: Strip, param: StripParam) {
  const s = useEditor();
  const [own, setOwn] = useState<number | null>(null);
  const a = stripParam(strip, param);
  const moving = !!a.keys?.length || (strip.mode ?? 'read') !== 'read';
  const [now, setNow] = useState(() => s.rides.valueOf(id, param));
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => setNow(s.rides.valueOf(id, param)), 60);
    return () => clearInterval(timer);
  }, [s, id, param, moving]);
  return {
    value: own ?? (moving ? now : valueAt(a, 0)),
    drag: (v: number) => { setOwn(v); s.rides.drag(id, param, v); },
    drop: (v: number) => { setOwn(null); setNow(v); s.rides.drop(id, param, v); },
    cancel: () => { setOwn(null); s.program?.mixer.hold(id, param, null); },
  };
}

type ColumnProps = { id: string; name: string; kind: 'track' | 'bus' | 'master'; muted: boolean; solo: boolean; sequence: Sequence; chosen: boolean; pick: () => void; readOnly: boolean };
function Column({ id, name, kind, muted, solo, sequence: q, chosen, pick, readOnly }: ColumnProps) {
  const t = useTranslations('mixer');
  const s = useEditor();
  const strip = stripOf(q, id)!;
  const gain = useKnob(id, strip, 'gain');
  const pan = useKnob(id, strip, 'pan');
  const db = Math.max(LOW, Math.round(toDb(gain.value) * 10) / 10);
  const small = 'h-6 min-w-6 rounded border border-line px-1 text-xs text-muted hover:bg-raised disabled:opacity-50';
  const mute = () => (kind === 'bus' ? s.run(updateBus, { busId: id, muted: !muted }) : s.run(updateTrack, { trackId: id, patch: { muted: !muted } }));
  const mode = strip.mode ?? 'read';
  const label = (what: string) => `${name}: ${what}`;
  const panEdit = { label: label(t('pan')), disabled: readOnly, min: -100, max: 100, step: 1, value: Math.round(pan.value * 100), onDrag: (v: number) => pan.drag(v / 100), onCommit: (v: number) => pan.drop(v / 100) };
  return (
    <div data-strip={id} role="group" aria-label={name} onPointerDownCapture={pick} onFocusCapture={pick} className={`flex w-24 shrink-0 flex-col items-stretch gap-1 bg-panel px-1.5 py-1.5 ${chosen ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''}`}>
      <span className="truncate text-center text-sm" title={name}>{name}</span>
      <Slider {...panEdit} />
      <div className="flex justify-center"><NumberField {...panEdit} digits={0} onCancel={pan.cancel} /></div>
      <div className="flex h-36 justify-center gap-2">
        <input
          type="range" aria-label={label(t('fader'))} aria-valuetext={`${db} ${t('db')}`} min={0} max={1} step={0.001} value={toPlace(gain.value)} disabled={readOnly}
          className="h-full w-5 accent-accent [direction:rtl] [writing-mode:vertical-lr]"
          onChange={(e) => gain.drag(toGain(Number(e.target.value)))} onPointerUp={(e) => gain.drop(toGain(Number(e.currentTarget.value)))} onPointerCancel={gain.cancel}
          onPointerDown={(e) => { if (e.button === 0 && mode !== 'read') gain.drag(toGain(Number(e.currentTarget.value))); }}
          onKeyUp={(e) => { if (/^(Arrow|Home|End|Page)/.test(e.key)) gain.drop(toGain(Number(e.currentTarget.value))); }}
          onDoubleClick={() => gain.drop(1)}
        />
        <Level id={id} />
      </div>
      <div className="flex justify-center"><NumberField label={label(t('volume'))} value={db} min={LOW} max={12} step={0.1} digits={1} unit={t('db')} disabled={readOnly} onDrag={(v) => gain.drag(v <= LOW ? 0 : fromDb(v))} onCommit={(v) => gain.drop(v <= LOW ? 0 : fromDb(v))} onCancel={gain.cancel} /></div>
      <div className="flex justify-center gap-1">
        {kind !== 'master' && <button type="button" aria-label={label(t('mute'))} title={t('mute')} aria-pressed={muted} disabled={readOnly} onClick={mute} className={`${small} aria-pressed:border-bad aria-pressed:text-bad`}>M</button>}
        {kind === 'track' && <button type="button" aria-label={label(t('solo'))} title={t('solo')} aria-pressed={solo} disabled={readOnly} onClick={() => s.run(updateTrack, { trackId: id, patch: { solo: !solo } })} className={`${small} aria-pressed:border-accent aria-pressed:text-accent`}>S</button>}
        {strip.effects.length > 0 && <span className="self-center text-xs text-muted" title={t('inserts')}>fx {strip.effects.length}</span>}
      </div>
      <select aria-label={label(t('mode'))} title={t(`modeHints.${mode}`)} value={mode} disabled={readOnly} onChange={(e) => s.run(setAutomation, { strip: id, mode: e.target.value as AutomationMode })} className={`${SELECT} text-xs ${mode === 'read' ? '' : 'text-bad'}`}>
        {AUTOMATION_MODES.map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
      </select>
    </div>
  );
}

/** Столбики полосы: слева и справа, с удержанием пика. */
function Level({ id }: { id: string }) {
  const s = useEditor();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    let still = 0;
    const hold = [{ now: 0, peak: 0, at: 0 }, { now: 0, peak: 0, at: 0 }];
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const c = canvas.current;
      const v = s.program?.mixer.stripLevel(id) ?? { l: 0, r: 0 };
      still = v.l + v.r > 0 ? 0 : still + 1;
      if (!c || still > 200) return;
      const k = devicePixelRatio || 1;
      const [w, h] = [c.clientWidth, c.clientHeight];
      if (c.width !== Math.round(w * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
      const g = c.getContext('2d')!;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.clearRect(0, 0, w, h);
      const now = performance.now();
      const y = (x: number) => (Math.max(LOW, Math.min(0, toDb(x))) / LOW) * h;
      [v.l, v.r].forEach((x, i) => {
        const m = hold[i]!;
        m.now = Math.max(x, m.now * 0.9);
        if (x >= m.peak || now - m.at > 1500) { m.peak = x; m.at = now; }
        g.fillStyle = '#191919';
        g.fillRect(i * 7, 0, 6, h);
        g.fillStyle = m.now >= 1 ? '#f08a7e' : m.now > 0.5 ? '#f0c23c' : '#7fc98f';
        g.fillRect(i * 7, y(m.now), 6, h - y(m.now));
        if (m.peak > 0.001) { g.fillStyle = m.peak >= 1 ? '#f08a7e' : '#e6e6e6'; g.fillRect(i * 7, y(m.peak), 6, 1.5); }
      });
      c.dataset.level = String(Math.round(Math.max(hold[0]!.now, hold[1]!.now) * 1000));
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [s, id]);
  return <canvas ref={canvas} aria-hidden className="h-full w-[13px]" />;
}

/** Выход, посылы, 5.1 и эффекты выбранной полосы. */
function Details({ id, name, sequence: q, readOnly }: { id: string; name: string; sequence: Sequence; readOnly: boolean }) {
  const t = useTranslations('mixer');
  const s = useEditor();
  const strip = stripOf(q, id)!;
  const others = Object.values(q.buses ?? {}).filter((b) => b.id !== id);
  const bus: Bus | undefined = q.buses?.[id];
  const track = q.tracks[id];
  const master = id === MASTER_STRIP;
  const ridden = STRIP_PARAMS.filter((k) => strip[k]?.keys?.length);
  return (
    <div className="grid gap-2 px-3 py-3">
      <div className="flex items-center gap-2">
        {bus && !readOnly ? <input key={bus.name} aria-label={t('rename')} defaultValue={bus.name} maxLength={200} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== bus.name) s.run(updateBus, { busId: id, name: v }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="h-8 min-w-0 flex-1 rounded border border-line bg-bg px-2" /> : <h3 className="min-w-0 flex-1 truncate">{name}</h3>}
        {bus && !readOnly && <Button onClick={() => s.run(removeBus, { busId: id })}>{t('removeBus')}</Button>}
      </div>
      {track && q.audio.layout === '5.1' && (['depth', 'center', 'lfe'] as const).map((k) => <Knob key={k} id={id} strip={strip} param={k} label={t(`wide.${k}`)} max={k === 'lfe' ? 200 : 100} readOnly={readOnly} />)}
      {!master && (
        <Row label={t('out')}>
          <select aria-label={t('out')} value={strip.out ?? ''} disabled={readOnly} onChange={(e) => s.run(setRoute, { strip: id, out: e.target.value || null })} className={SELECT}><option value="">{t('master')}</option>{others.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        </Row>
      )}
      {!master && others.map((b) => {
        const send = strip.sends.find((x) => x.to === b.id);
        const label = t('sendTo', { name: b.name });
        const put = (v: number, done: boolean) => { const args = { strip: id, to: b.id, gain: v <= LOW ? 0 : fromDb(v) }; if (done) s.settle(setSend, args); else s.tweak(setSend, args); };
        const edit = { label, disabled: readOnly, value: send ? Math.max(LOW, Math.round(toDb(send.gain.value) * 10) / 10) : LOW, min: LOW, max: 12, step: 0.1, onDrag: (v: number) => put(v, false), onCommit: (v: number) => put(v, true) };
        return (
          <Row key={b.id} label={label}>
            {!send ? <button type="button" disabled={readOnly} onClick={() => s.run(setSend, { strip: id, to: b.id, gain: 0.5 })} className="rounded px-2 py-0.5 text-sm text-muted hover:bg-raised disabled:opacity-50">{t('addSend')}</button> : (
              <>
                <NumberField {...edit} digits={1} unit={t('db')} onCancel={() => void s.settle(null)} /><Slider {...edit} />
                <label className="flex items-center gap-1 text-xs whitespace-nowrap text-muted" title={t('preHint')}><input type="checkbox" checked={send.pre} disabled={readOnly} onChange={(e) => s.run(setSend, { strip: id, to: b.id, gain: send.gain.value, pre: e.target.checked })} className="size-4 accent-accent" />{t('pre')}</label>
                {!readOnly && <button type="button" aria-label={t('removeSend', { name: b.name })} title={t('removeSend', { name: b.name })} onClick={() => s.run(setSend, { strip: id, to: b.id, gain: null })} className="px-1 text-muted hover:text-bad">×</button>}
              </>
            )}
          </Row>
        );
      })}
      {ridden.map((k) => (
        <Row key={k} label={t('automation')}>
          <span className="min-w-0 flex-1 truncate text-sm">{t(`rides.${k}`, { n: strip[k]!.keys!.length })}</span>
          {!readOnly && <button type="button" aria-label={t('dropRide', { name: t(`rideNames.${k}`) })} title={t('dropRide', { name: t(`rideNames.${k}`) })} onClick={() => { const v = valueAt(strip[k]!, s.frame); s.run(writeStrip, { strip: id, writes: [{ param: k, from: 0, to: Number.MAX_SAFE_INTEGER, keys: [] }] }); s.run(setStrip, { strip: id, param: k, value: v, at: 0 }); }} className="px-1 text-muted hover:text-bad">×</button>}
        </Row>
      ))}
      <Inserts id={id} effects={strip.effects} readOnly={readOnly} />
    </div>
  );
}

function Knob({ id, strip, param, label, max, readOnly }: { id: string; strip: Strip; param: StripParam; label: string; max: number; readOnly: boolean }) {
  const k = useKnob(id, strip, param);
  const f = { label, disabled: readOnly, value: Math.round(k.value * 100), min: 0, max, step: 1, onDrag: (v: number) => k.drag(v / 100), onCommit: (v: number) => k.drop(v / 100) };
  return <Row label={label}><NumberField {...f} digits={0} unit="%" onCancel={k.cancel} /><Slider {...f} /></Row>;
}

function Inserts({ id, effects, readOnly }: { id: string; effects: Effect[]; readOnly: boolean }) {
  const t = useTranslations('mixer');
  const look = useTranslations('look');
  const s = useEditor();
  const { doc } = useSequence();
  const draft = useEditorState((x) => x.draft !== null);
  const [open, setOpen] = useState<string | null>(null);
  const save = (next: Effect[], done = true) => { const args = { strip: id, effects: next }; if (done) s.settle(setStripEffects, args); else s.tweak(setStripEffects, args); };
  const patch = (e: Effect, more: Partial<Effect>, done = true) => save(effects.map((x) => (x.id === e.id ? { ...x, ...more } : x)), done);
  const files = Object.values(doc.mediaRefs).filter((r) => r.kind === 'audio' || r.hasAudio);
  const small = 'rounded px-1.5 py-0.5 text-muted hover:bg-raised hover:text-text disabled:opacity-40';
  return (
    <section className="grid gap-1.5" aria-label={t('inserts')}>
      <div className="flex items-center gap-2">
        <h4 className="flex-1 text-sm text-muted">{t('inserts')}</h4>
        {!readOnly && (
          <select aria-label={t('addInsert')} value="" onChange={(x) => { if (!x.target.value) return; const e = newEffect(x.target.value, crypto.randomUUID(), Math.floor(Math.random() * 1e6)); save([...effects, e]); setOpen(e.id); }} className={SELECT}>
            <option value="">{t('addInsert')}</option>
            {SOUND_GROUPS.map((g) => <optgroup key={g} label={look(`soundGroups.${g}`)}>{SOUND_EFFECT_TYPES.filter((x) => SOUND_EFFECTS[x].group === g).map((x) => <option key={x} value={x}>{look(`effects.${x}`)}</option>)}</optgroup>)}
          </select>
        )}
      </div>
      {effects.map((e, n) => {
        const def = effectDef(e.type);
        const name = def ? look(`effects.${e.type}`) : look('unknownEffect');
        const swap = (to: number) => { const next = effects.filter((x) => x !== e); next.splice(to, 0, e); save(next); };
        return (
          <div key={e.id} className="rounded border border-line">
            <div className="flex items-center gap-1.5 px-2 py-1 text-sm">
              <input type="checkbox" checked={e.enabled} disabled={readOnly} aria-label={look('enabled', { name })} onChange={(x) => patch(e, { enabled: x.target.checked })} className="size-4 accent-accent" />
              <button type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)} className="min-w-0 flex-1 truncate text-left">{name}</button>
              {!readOnly && <><button type="button" aria-label={`${name}: ${look('up')}`} title={look('up')} disabled={n === 0} onClick={() => swap(n - 1)} className={small}>↑</button><button type="button" aria-label={`${name}: ${look('down')}`} title={look('down')} disabled={n === effects.length - 1} onClick={() => swap(n + 1)} className={small}>↓</button><button type="button" aria-label={`${name}: ${look('removeEffect')}`} title={look('removeEffect')} onClick={() => save(effects.filter((x) => x !== e))} className={small}>×</button></>}
            </div>
            {open === e.id && def && (
              <div className="grid gap-1 border-t border-line px-2 py-1.5" data-draft={draft || undefined}>
                {Object.entries(def.params).filter(([k]) => e.type !== 'impulse' || k !== 'file' || e.params.space?.value === 'file').map(([k, p]) => {
                  const label = e.type === 'eq' ? `${k.slice(1, 2)}. ${look(`params.${k.slice(2)}`)}` : look(`params.${k}`);
                  const put = (v: unknown, done: boolean) => patch(e, { params: { ...e.params, [k]: { value: v as number } } }, done);
                  const edit = { label, disabled: readOnly, onDrag: (v: unknown) => put(v, false), onCommit: (v: unknown) => put(v, true), onCancel: () => void s.settle(null) };
                  return <Row key={k} label={label}><ParamField def={p} value={e.params[k]?.value ?? p.value} edit={edit} lut={p.type === 'sound' && <select aria-label={label} value={(e.params[k]?.value as string) ?? ''} disabled={readOnly} onChange={(x) => put(x.target.value, true)} className={SELECT}><option value="">{look('pickFile')}</option>{files.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>} /></Row>;
                })}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
