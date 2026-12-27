'use client';

import { BLEND_MODES, effectDef, EASINGS, easingOf, MASK_KINDS, type Easing, type Effect, type Item, type Key, type Mask, type Tick } from '@editor/schema';
import {
  addMask, dropKeys, easeKeys, editKeys, enableEffect, moveEffect, moveMask, propertyOf, removeEffect, removeMask, resetMotion, reverseKeys, setKeys, setLook, setProperty, stretchKeys, updateMask,
} from '@editor/timeline';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { addEffectPreset, addLut, lookKeys, removeLut, useLuts } from '@/entities/look';
import { useEditor, useEditorState, useSequence } from '@/features/editor';
import { useErrorText } from '@/shared/api/use-error-text';
import { Button, FormError, Menu, TextField } from '@/shared/ui';
import { measureColor } from './auto';
import { EqGraph } from './eq';
import { CurvePicker, RangePicker, Wheels } from './grade';
import { SoundFields } from './sound';
import { ColorTagField, TimeFields } from './time';
import { AnimFields, LookFields, ShapeFields, TextFields } from './title';
import { TransitionPanel } from './transition';
import { MaskTrack, MatteFields, Silhouette, Stabilize, Tracking } from './vision';
import { EasingSelect, NumberField, Slider } from './controls';
import { paired, ParamField, pathKey, Property, useLocalTime, type KeyPick, type Keys } from './property';

/** Панель «Свойства»: движение, кадрирование, прозрачность, эффекты и маски выбранного клипа. */
export function Inspector({ workspaceId, readOnly }: { workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('look');
  const { sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const picked = useEditorState((x) => x.transition);
  const transition = picked ? sequence.transitions[picked] : undefined;
  if (transition) return <TransitionPanel key={transition.id} transition={transition} readOnly={readOnly || !!sequence.tracks[transition.trackId]?.locked} />;
  const chosen = [...selection].map((i) => sequence.items[i]).filter((i) => i !== undefined);
  const item = chosen.find((i) => sequence.tracks[i.trackId]?.kind === 'video');
  if (!item && chosen.some((i) => i.caption)) return <CaptionHint />;
  const heard = item ? undefined : chosen.find((i) => i.audio);
  if (heard) return <Clip key={heard.id} item={heard} workspaceId={workspaceId} readOnly={readOnly || !!sequence.tracks[heard.trackId]?.locked} />;
  if (!item) return <p className="grid h-full place-items-center p-6 text-center text-sm text-muted">{t('pickClip')}</p>;
  return <Clip key={item.id} item={item} workspaceId={workspaceId} readOnly={readOnly || !!sequence.tracks[item.trackId]?.locked} />;
}

function CaptionHint() {
  const titles = useTranslations('titles');
  const s = useEditor();
  return <div className="grid h-full content-center justify-items-center gap-3 p-6 text-center text-sm text-muted"><p>{titles('captionHint')}</p><Button onClick={() => s.setSide('captions')}>{titles('openCaptions')}</Button></div>;
}

function Clip({ item, workspaceId, readOnly }: { item: Item; workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const now = useLocalTime(item);
  const [pick, setPick] = useState<KeyPick>(new Map());
  const [uniform, setUniform] = useState(() => JSON.stringify(item.motion.scaleX) === JSON.stringify(item.motion.scaleY));
  const keys = { pick, setPick };
  const row = { item, t: now, keys, readOnly };
  const titles = useTranslations('titles');
  const adjustment = item.kind === 'adjustment';
  const sound = !!item.audio;
  const drawn = !!item.graphic && !!(item.text || item.shape);
  const ref = item.mediaRefId ? doc.mediaRefs[item.mediaRefId] : undefined;
  const owned = new Set(item.effects.flatMap((e) => e.maskIds));

  const number = (path: string[], label: string, o: { k: number; min: number; max: number; step: number; digits: number; unit?: string; slider?: [number, number] }) => (
    <Property key={path.join()} {...row} path={path} label={label}>
      {(v, edit) => (
        <>
          <NumberField {...edit} value={(v as number) * o.k} min={o.min} max={o.max} step={o.step} digits={o.digits} unit={o.unit ?? ''} onDrag={(x) => edit.onDrag(x / o.k)} onCommit={(x) => edit.onCommit(x / o.k)} />
          {o.slider && <Slider label={label} disabled={readOnly} value={(v as number) * o.k} min={o.slider[0]} max={o.slider[1]} step={o.step} onDrag={(x) => edit.onDrag(x / o.k)} onCommit={(x) => edit.onCommit(x / o.k)} />}
        </>
      )}
    </Property>
  );
  const px = (k: number) => ({ k, min: -k * 20, max: k * 20, step: 1, digits: 1 });
  const pct = (max: number, slider?: number) => ({ k: 100, min: 0, max, step: 0.1, digits: 1, unit: '%', ...(slider ? { slider: [0, slider] as [number, number] } : {}) });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        <p className="truncate py-2 text-sm">{adjustment ? t('adjustment') : item.text ? item.text.content.split('\n')[0] : item.shape ? titles(`kinds.${item.shape.kind}`) : doc.mediaRefs[item.mediaRefId ?? '']?.name}</p>
        {drawn && item.text && <Section title={titles('text')}><TextFields item={item} workspaceId={workspaceId} readOnly={readOnly} /></Section>}
        {drawn && item.shape && <Section title={titles('shape')}><ShapeFields item={item} readOnly={readOnly} /></Section>}
        {drawn && <Section title={titles('decor')} closed={!item.graphic!.decor.length}><LookFields item={item} part="decor" readOnly={readOnly} /></Section>}
        {drawn && <Section title={titles('plate')} closed={!item.graphic!.plate && !item.graphic!.knockout}><LookFields item={item} part="plate" readOnly={readOnly} /></Section>}
        {drawn && <Section title={titles('anim')}><AnimFields item={item} readOnly={readOnly} /></Section>}
        {sound && <Section title={t('sound')}><SoundFields {...row} /></Section>}
        {!adjustment && !sound && (
          <>
            <Section title={t('motion')} menu={readOnly ? undefined : [{ label: t('reset'), onSelect: () => void s.run(resetMotion, { ids: [item.id] }) }]}>
              {number(['motion', 'x'], t('x'), px(sequence.width))}
              {number(['motion', 'y'], t('y'), px(sequence.height))}
              {uniform ? <UniformScale {...row} /> : <>{number(['motion', 'scaleX'], t('scaleX'), pct(10_000, 200))}{number(['motion', 'scaleY'], t('scaleY'), pct(10_000, 200))}</>}
              <label className="flex items-center gap-2 pl-7 text-sm text-muted">
                <input type="checkbox" checked={uniform} disabled={readOnly} className="size-4 accent-accent" onChange={(e) => {
                  setUniform(e.target.checked);
                  if (e.target.checked) { const x = item.motion.scaleX; s.run(setKeys, { itemId: item.id, path: ['motion', 'scaleY'], keys: x.keys ?? [], value: x.value }); }
                }} />{t('uniform')}
              </label>
              {number(['motion', 'rotation'], t('rotation'), { k: 1, min: -36_000, max: 36_000, step: 0.1, digits: 1, unit: '°', slider: [-180, 180] })}
              {number(['motion', 'anchorX'], t('anchorX'), { k: 100, min: -1000, max: 1000, step: 0.1, digits: 1, unit: '%' })}
              {number(['motion', 'anchorY'], t('anchorY'), { k: 100, min: -1000, max: 1000, step: 0.1, digits: 1, unit: '%' })}
              {!drawn && <Plain label={t('fit')}>
                <select aria-label={t('fit')} value={item.motion.fit} disabled={readOnly} onChange={(e) => s.run(setLook, { ids: [item.id], fit: e.target.value as 'fit' })} className="h-7 rounded bg-raised px-1">
                  {(['fit', 'fill', 'stretch'] as const).map((f) => <option key={f} value={f}>{t(`fits.${f}`)}</option>)}
                </select>
              </Plain>}
            </Section>
            <Section title={t('crop')} closed={!['left', 'right', 'top', 'bottom'].some((k) => { const c = item.motion.crop[k as 'left']; return c.value || c.keys?.length; })}>
              {(['left', 'right', 'top', 'bottom', 'feather'] as const).map((k) => number(['motion', 'crop', k], t(`crops.${k}`), pct(100, 100)))}
            </Section>
          </>
        )}
        {!sound && <Section title={t('opacity')}>
          {number(['opacity'], t('opacity'), pct(100, 100))}
          <Plain label={t('blend')}>
            <select aria-label={t('blend')} value={item.blend} disabled={readOnly} onChange={(e) => s.run(setLook, { ids: [item.id], blend: e.target.value as Item['blend'] })} className="h-7 rounded bg-raised px-1">
              {BLEND_MODES.map((m) => <option key={m} value={m}>{t(`blends.${m}`)}</option>)}
            </select>
          </Plain>
          <MatteFields item={item} readOnly={readOnly} />
          <Masks {...row} masks={item.masks.filter((m) => !owned.has(m.id))} effectId={null} />
        </Section>}
        {item.kind === 'media' && !sound && ref?.kind !== 'image' && <Section title={t('stabilize')} closed={!item.stabilize}><Stabilize item={item} readOnly={readOnly} /></Section>}
        {item.kind === 'media' && !sound && ref?.kind !== 'image' && <Section title={t('tracking')} closed={!item.trackers?.length}><Tracking item={item} readOnly={readOnly} /></Section>}
        {!adjustment && ref?.kind !== 'image' && ref && <Section title={t('time')} closed={!item.time.curve.keys?.length && item.time.curve.value === 1 && !item.time.reverse}><TimeFields item={item} readOnly={readOnly} />{!sound && <ColorTagField mediaRef={ref} readOnly={readOnly} />}</Section>}
        {item.effects.map((e, i) => <EffectBlock key={e.id} {...row} effect={e} index={i} workspaceId={workspaceId} />)}
        <div className="flex flex-wrap gap-2 pt-3">
          {!readOnly && <Button onClick={() => s.setSide('effects')}>{t('addEffect')}</Button>}
          {!readOnly && item.effects.length > 0 && <SavePreset item={item} workspaceId={workspaceId} />}
        </div>
      </div>
      <KeyBar item={item} now={now} keys={keys} readOnly={readOnly} />
    </div>
  );
}

function Section({ title, children, menu, closed, lead }: { title: string; children: ReactNode; menu?: { label: string; onSelect: () => void; danger?: boolean }[]; closed?: boolean; lead?: ReactNode }) {
  const t = useTranslations('look');
  const [open, setOpen] = useState(!closed);
  return (
    <section className="border-t border-line py-1.5">
      <div className="flex min-h-8 items-center gap-1.5">
        {lead}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium">
          <svg viewBox="0 0 10 10" className={`size-2.5 shrink-0 fill-muted ${open ? 'rotate-90' : ''}`} aria-hidden><path d="M2 1l6 4-6 4z" /></svg><span className="truncate">{title}</span>
        </button>
        {menu && menu.length > 0 && <div className="scale-90"><Menu label={t('actions', { name: title })} items={menu} /></div>}
      </div>
      {open && <div className="grid gap-1 pb-1.5">{children}</div>}
    </section>
  );
}
const Plain = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[1.25rem_7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm"><span /><span className="truncate text-muted">{label}</span><div className="flex items-center gap-2">{children}</div></div>
);

type Row = { item: Item; t: Tick; keys: Keys; readOnly: boolean };

/** Общий масштаб пишет одно значение сразу по обеим осям. */
function UniformScale(row: Row) {
  const t = useTranslations('look');
  const s = useEditor();
  const { item, t: now, readOnly } = row;
  const both = (v: number) => {
    const at = item.start + now;
    // Две оси одним шагом отмены: значение оси Y подставляем в тот же набор ключей.
    const x = item.motion.scaleX.keys;
    return x?.length ? { ids: [item.id], path: ['motion', 'scaleX'], value: v / 100, at } : null;
  };
  return (
    <Property {...row} path={['motion', 'scaleX']} label={t('scale')} animate>
      {(v) => {
        const edit = (x: number, done: boolean) => {
          const animated = both(x);
          const edits = (['scaleX', 'scaleY'] as const).map((k) => {
            const old = item.motion.scaleX.keys ?? [];
            const here = old.find((q) => q.t === now);
            const near = here ?? old.findLast((q) => q.t < now) ?? old[0];
            const key: Key = { ...(here ?? { t: now, interp: near?.interp ?? 'linear' }), t: now, v: x / 100 } as Key;
            return { path: ['motion', k], keys: [...old.filter((q) => q.t !== now), key] };
          });
          if (animated) return done ? s.settle(editKeys, { itemId: item.id, edits }) : s.tweak(editKeys, { itemId: item.id, edits });
          const args = { ids: [item.id], scale: x / 100 };
          return done ? s.settle(setLook, args) : s.tweak(setLook, args);
        };
        const f = { label: t('scale'), disabled: readOnly, value: (v as number) * 100, step: 0.1, onDrag: (x: number) => void edit(x, false), onCommit: (x: number) => void edit(x, true) };
        return <><NumberField {...f} min={0} max={10_000} digits={1} unit="%" onCancel={() => void s.settle(null)} /><Slider {...f} min={0} max={200} /></>;
      }}
    </Property>
  );
}

/** Эти строки показаны колёсами, поэтому отдельно они нужны только для ключей. */
const WHEEL_ROWS = Object.fromEntries(['shadows', 'mids', 'highlights', 'offset'].flatMap((k) => [[k, 1], [`${k}Level`, 1]]));

function EffectBlock({ effect: e, index, workspaceId, ...row }: Row & { effect: Effect; index: number; workspaceId: string }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { item, readOnly } = row;
  const def = effectDef(e.type);
  const tabbed = e.type === 'curves' || e.type === 'hslCurves';
  const [curve, setCurve] = useState(() => (e.type === 'hslCurves' ? 'hueSat' : 'all'));
  const axis = def?.params[curve]?.type === 'curve' ? def.params[curve].axis : undefined;
  const [band, setBand] = useState(3);
  const [wheelKeys, setWheelKeys] = useState(false);
  const sound = !!item.audio;
  const title = def ? t(`effects.${e.type}`) : t('unknownEffect');
  const at = { itemId: item.id, effectId: e.id };
  const auto = async () => {
    const v = await measureColor(s, item, item.effects.slice(0, index).filter((x) => x.enabled).length);
    if (!v) return s.inform('autoFailed');
    for (const [name, value] of Object.entries(v)) s.run(setProperty, { ids: [item.id], path: ['effects', e.id, 'params', name], value, at: item.start + row.t });
  };
  return (
    <Section
      title={title}
      lead={<input type="checkbox" checked={e.enabled} disabled={readOnly} aria-label={t('enabled', { name: title })} onChange={(x) => s.run(enableEffect, { ...at, enabled: x.target.checked })} className="size-4 shrink-0 accent-accent" />}
      menu={readOnly ? undefined : [
        ...(e.type === 'basic' ? [{ label: t('auto'), onSelect: () => void auto() }] : []),
        ...(index > 0 ? [{ label: t('up'), onSelect: () => void s.run(moveEffect, { ...at, to: index - 1 }) }] : []),
        ...(index < item.effects.length - 1 ? [{ label: t('down'), onSelect: () => void s.run(moveEffect, { ...at, to: index + 1 }) }] : []),
        ...(sound ? [] : MASK_KINDS).map((kind) => ({ label: t(`addMask.${kind}`), onSelect: () => mask(s, item, e.id, kind) })),
        { label: t('removeEffect'), danger: true, onSelect: () => void s.run(removeEffect, at) },
      ]}
    >
      {def && (
        <>
          {tabbed && (
            <div className="flex flex-wrap gap-1 pl-7">
              {Object.keys(def.params).map((k) => <button key={k} type="button" aria-pressed={curve === k} onClick={() => setCurve(k)} className="rounded px-2 py-0.5 text-sm text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text">{t(`params.${k}`)}</button>)}
            </div>
          )}
          {e.type === 'wheels' && <Wheels item={item} effect={e} t={row.t} readOnly={readOnly} />}
          {e.type === 'removeBackground' && <Silhouette item={item} effect={e} workspaceId={workspaceId} readOnly={readOnly} />}
          {e.type === 'secondary' && <RangePicker item={item} effect={e} t={row.t} readOnly={readOnly} />}
          {e.type === 'hslCurves' && axis && <CurvePicker item={item} effect={e} t={row.t} readOnly={readOnly} curve={curve} axis={axis} />}
          {e.type === 'eq' && <EqGraph item={item} effect={e} t={row.t} band={band} onBand={setBand} readOnly={readOnly} />}
          {Object.entries(def.params).filter(([k]) => (!tabbed || k === curve) && (e.type !== 'wheels' || !(k in WHEEL_ROWS) || e.params[k]?.keys?.length || wheelKeys) && (e.type !== 'eq' || k.startsWith(`b${band}`)) && (e.type !== 'removeBackground' || (k !== 'matte' && k !== 'from')) && (e.type !== 'impulse' || k !== 'file' || e.params.space?.value === 'file')).map(([k, p]) => (
            <Property key={k} {...row} path={['effects', e.id, 'params', k]} label={t(`params.${e.type === 'eq' ? k.slice(2) : k}`)} animate={p.type !== 'lut' && p.type !== 'sound'}>
              {(v, edit) => <ParamField def={p} value={v} edit={edit} tone={k} lut={p.type === 'lut' ? <LutField workspaceId={workspaceId} value={v as string} edit={edit} /> : p.type === 'sound' && <SoundFile value={v as string} edit={edit} />} />}
            </Property>
          ))}
          {e.type === 'wheels' && <label className="flex items-center gap-2 pl-7 text-sm text-muted"><input type="checkbox" checked={wheelKeys} onChange={(x) => setWheelKeys(x.target.checked)} className="size-4 accent-accent" />{t('wheelKeys')}</label>}
          <Property {...row} path={['effects', e.id, 'amount']} label={t('amount')}>
            {(v, edit) => {
              const f = { ...edit, value: (v as number) * 100, min: 0, max: 100, step: 1, onDrag: (x: number) => edit.onDrag(x / 100), onCommit: (x: number) => edit.onCommit(x / 100) };
              return <><NumberField {...f} digits={0} unit="%" /><Slider {...f} /></>;
            }}
          </Property>
          {!sound && <Masks {...row} masks={item.masks.filter((m) => e.maskIds.includes(m.id))} effectId={e.id} />}
        </>
      )}
    </Section>
  );
}

/** Импульс комнаты из медиатеки проекта. */
function SoundFile({ value, edit }: { value: string; edit: { onCommit: (v: unknown) => void; disabled: boolean; label: string } }) {
  const t = useTranslations('look');
  const { doc } = useSequence();
  const list = Object.values(doc.mediaRefs).filter((r) => r.kind === 'audio' || r.hasAudio);
  return <select aria-label={edit.label} value={value} disabled={edit.disabled} onChange={(e) => edit.onCommit(e.target.value)} className="h-7 min-w-0 rounded bg-raised px-1"><option value="">{t('pickFile')}</option>{list.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>;
}

function mask(s: ReturnType<typeof useEditor>, item: Item, effectId: string | null, kind: (typeof MASK_KINDS)[number]): void {
  s.ui.setState({ tracker: null });
  if (kind === 'path') { s.ui.setState({ pen: { itemId: item.id, effectId }, mask: null }); return s.inform('penMask'); }
  if (!s.run(addMask, { itemId: item.id, effectId, kind })) return;
  s.ui.setState({ mask: s.sequence.items[item.id]?.masks.at(-1)?.id ?? null });
}

function Masks({ masks, effectId, ...row }: Row & { masks: Mask[]; effectId: string | null }) {
  const t = useTranslations('look');
  const s = useEditor();
  const shown = useEditorState((x) => x.mask);
  const { item, readOnly } = row;
  const field = (path: string[], label: string, o: { min: number; max: number; unit: string }) => (
    <Property key={path.join()} {...row} path={path} label={label}>
      {(v, edit) => {
        const k = o.unit === '%' ? 100 : 1;
        const f = { ...edit, value: (v as number) * k, min: o.min, max: o.max, step: o.unit === '%' ? 0.1 : 1, onDrag: (x: number) => edit.onDrag(x / k), onCommit: (x: number) => edit.onCommit(x / k) };
        return <><NumberField {...f} digits={1} unit={o.unit} /><Slider {...f} /></>;
      }}
    </Property>
  );
  return (
    <>
      {masks.map((m, i) => (
        <div key={m.id} className="mt-1 grid gap-1 rounded bg-raised/40 py-1.5 pr-1">
          <div className="flex items-center gap-2 pl-2 text-sm">
            <button type="button" aria-pressed={shown === m.id} title={t('showMask')} onClick={() => s.ui.setState({ mask: shown === m.id ? null : m.id, tracker: null })} className="flex-1 truncate text-left aria-pressed:text-accent">{t(`masks.${m.kind}`)}</button>
            {i > 0 && (
              <select aria-label={t('maskMode')} value={m.mode} disabled={readOnly} onChange={(x) => s.run(updateMask, { itemId: item.id, maskId: m.id, mode: x.target.value as Mask['mode'] })} className="h-7 rounded bg-raised px-1">
                {(['add', 'subtract', 'intersect'] as const).map((k) => <option key={k} value={k}>{t(`modes.${k}`)}</option>)}
              </select>
            )}
            <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={m.inverted} disabled={readOnly} onChange={(x) => s.run(updateMask, { itemId: item.id, maskId: m.id, inverted: x.target.checked })} className="size-4 accent-accent" />{t('invert')}</label>
            {!readOnly && i > 0 && <button type="button" aria-label={t('maskUp')} title={t('maskUp')} onClick={() => s.run(moveMask, { itemId: item.id, maskId: m.id, before: masks[i - 1]!.id })} className="grid size-6 place-items-center rounded text-muted hover:bg-raised hover:text-text">↑</button>}
            {!readOnly && <button type="button" aria-label={t('removeMask')} title={t('removeMask')} onClick={() => s.run(removeMask, { itemId: item.id, maskId: m.id })} className="grid size-6 place-items-center rounded text-muted hover:bg-raised hover:text-bad">×</button>}
          </div>
          <MaskTrack item={item} mask={m} readOnly={readOnly} />
          {field(['masks', m.id, 'feather'], t('feather'), { min: 0, max: 100, unit: '%' })}
          {field(['masks', m.id, 'expansion'], t('expansion'), { min: -50, max: 50, unit: '%' })}
          {field(['masks', m.id, 'opacity'], t('opacity'), { min: 0, max: 100, unit: '%' })}
          {m.kind === 'path' && <Property {...row} path={['masks', m.id, 'params', 'path']} label={t('maskParams.path')}>{(v) => <span className="text-muted">{t('maskNodes', { n: (v as unknown[]).length })}</span>}</Property>}
          {Object.keys(m.params).filter((k) => k !== 'path').map((k) => field(['masks', m.id, 'params', k], t(`maskParams.${k}`), k === 'rotation' ? { min: -180, max: 180, unit: '°' } : { min: k === 'x' || k === 'y' ? -50 : 0, max: k === 'radius' ? 100 : k === 'x' || k === 'y' ? 150 : 200, unit: '%' }))}
        </div>
      ))}
      {effectId === null && !readOnly && (
        <div className="flex gap-1 pl-7">
          {MASK_KINDS.map((k) => <button key={k} type="button" title={t(`addMask.${k}`)} aria-label={t(`addMask.${k}`)} onClick={() => mask(s, item, null, k)} className="grid h-7 w-9 place-items-center rounded text-muted hover:bg-raised hover:text-text"><svg viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-[1.400]" aria-hidden><path d={{ rectangle: 'M2 4h12v8H2z', ellipse: 'M8 3.500c3.500 0 6 2 6 4.500s-2.500 4.500-6 4.500S2 10.500 2 8s2.500-4.500 6-4.500z', linear: 'M2 8h12M4 11h8M6 14h4', path: 'M3 13C3 7 7 3 13 3M1.500 11.500h3v3h-3zM11.500 1.500h3v3h-3z' }[k]} /></svg></button>)}
        </div>
      )}
    </>
  );
}

/** Таблица цвета. Наведение показывает её на кадре (CC-16). */
function LutField({ workspaceId, value, edit }: { workspaceId: string; value: string; edit: { onDrag: (v: unknown) => void; onCommit: (v: unknown) => void; onCancel: () => void; disabled: boolean } }) {
  const t = useTranslations('look');
  const errorText = useErrorText();
  const queries = useQueryClient();
  const luts = useLuts(workspaceId);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queries.invalidateQueries({ queryKey: lookKeys.luts(workspaceId) });
  const upload = async (files: FileList) => {
    setError(null);
    try {
      for (const f of files) {
        const made = await addLut(workspaceId, f.name.replace(/\.cube$/i, '').slice(0, 200) || 'LUT', await f.text());
        await refresh();
        if (files.length === 1) edit.onCommit(made.id);
      }
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="grid w-full gap-1">
      <ul className="grid max-h-40 overflow-y-auto rounded border border-line" onPointerLeave={() => edit.onCancel()}>
        {[{ id: '', name: t('noLut') }, ...(luts.data ?? [])].map((l) => (
          <li key={l.id} className="flex">
            <button type="button" aria-pressed={l.id === value} disabled={edit.disabled} onPointerEnter={() => !edit.disabled && edit.onDrag(l.id)} onClick={() => edit.onCommit(l.id)} className="min-w-0 flex-1 truncate px-2 py-1 text-left hover:bg-raised aria-pressed:text-accent">{l.name}</button>
            {l.id && !edit.disabled && <button type="button" aria-label={t('removeLut', { name: l.name })} title={t('removeLut', { name: l.name })} onClick={() => void removeLut(workspaceId, l.id).then(refresh, (e) => setError(errorText(e)))} className="px-2 text-muted hover:text-bad">×</button>}
          </li>
        ))}
      </ul>
      {value && luts.data && !luts.data.some((l) => l.id === value) && <p className="text-bad">{t('lutLost')}</p>}
      {!edit.disabled && <button type="button" onClick={() => input.current!.click()} className="justify-self-start text-muted underline hover:text-text">{t('uploadLut')}</button>}
      <input ref={input} type="file" accept=".cube" multiple hidden onChange={(e) => { const f = e.target.files; if (f?.length) void upload(f).finally(() => { if (input.current) input.current.value = ''; }); }} />
      <FormError>{error}</FormError>
    </div>
  );
}

function SavePreset({ item, workspaceId }: { item: Item; workspaceId: string }) {
  const t = useTranslations('look');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const queries = useQueryClient();
  const [naming, setNaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!naming) return <Button variant="quiet" onClick={() => setNaming(true)}>{t('savePreset')}</Button>;
  return (
    <form className="grid w-full gap-2" onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const name = String(f.get('name')).trim();
      if (!name) return;
      const used = new Set(item.effects.flatMap((x) => x.maskIds));
      addEffectPreset(workspaceId, { name, shared: f.get('shared') === 'on', effects: item.effects, masks: item.masks.filter((m) => used.has(m.id)) })
        .then(() => { setNaming(false); return queries.invalidateQueries({ queryKey: lookKeys.presets(workspaceId) }); }, (x) => setError(errorText(x)));
    }}>
      <TextField label={t('presetName')} name="name" autoFocus maxLength={100} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="shared" className="size-4 accent-accent" />{t('presetShared')}</label>
      <FormError>{error}</FormError>
      <div className="flex gap-2"><Button type="submit">{app('save')}</Button><Button variant="quiet" onClick={() => setNaming(false)}>{app('cancel')}</Button></div>
    </form>
  );
}

/** Копия выбранных ключей: по значению, время от первого ключа. */
let copied: { path: string; keys: Key[] }[] = [];

/** Действия с выбранными ключами (CL-24). */
function KeyBar({ item, now, keys: { pick, setPick }, readOnly }: { item: Item; now: Tick; keys: Keys; readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const [, redraw] = useState(0);
  const chosen = useMemo(() => [...pick].flatMap(([k, times]) => { const path = k.split('/'); const a = propertyOf(item, path); const real = new Set(a?.keys?.filter((x) => times.has(x.t)).map((x) => x.t)); return a?.keys && real.size ? [{ path, all: a.keys, times: real }] : []; }), [pick, item]);
  const count = chosen.reduce((n, c) => n + c.times.size, 0);
  const every = chosen.flatMap((c) => [...c.times]);
  const [from, to] = [Math.min(...every), Math.max(...every)];
  const run = (f: (c: (typeof chosen)[number]) => Key[]) => s.run(editKeys, paired(item, chosen.map((c) => ({ path: c.path, keys: f(c) }))));
  const paste = () => {
    const edits = copied.flatMap((c) => { const path = c.path.split('/'); const a = propertyOf(item, path); return a ? [{ path, keys: [...(a.keys ?? []).filter((k) => !c.keys.some((x) => x.t + now === k.t)), ...c.keys.map((k) => ({ ...k, t: k.t + now }))] }] : []; });
    if (edits.length) s.run(editKeys, paired(item, edits));
    else s.inform('nothingToPaste');
  };
  // Delete внутри панели удаляет ключи, а не клип.
  useEffect(() => {
    if (!count || readOnly) return;
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPick(new Map());
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || (e.target as HTMLElement).closest?.('input, select, textarea')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run((c) => dropKeys(c.all, c.times));
      setPick(new Map());
    };
    addEventListener('keydown', down, true);
    return () => removeEventListener('keydown', down, true);
  });
  if (readOnly || (!count && !copied.length)) return null;
  const forms = new Set(chosen.flatMap((c) => c.all.map((k, i) => (c.times.has(k.t) ? easingOf(k, c.all[i + 1]) : undefined)).filter((x) => x !== undefined)));
  const cls = 'h-7 rounded px-2 hover:bg-raised disabled:opacity-40';
  return (
    <div className="flex flex-wrap items-center gap-1 border-t border-line px-3 py-1.5 text-sm">
      {count > 0 && (
        <>
          <span className="pr-1 text-muted">{t('keysPicked', { count })}</span>
          <EasingSelect value={forms.size === 1 ? ([...forms][0] as Easing | null) : null} onChange={(e) => e in EASINGS && run((c) => easeKeys(c.all, c.times, e))} />
          <button type="button" className={cls} onClick={() => { copied = chosen.map((c) => ({ path: pathKey(c.path), keys: c.all.filter((k) => c.times.has(k.t)).map((k) => ({ ...k, t: k.t - from })) })); redraw((n) => n + 1); }}>{t('copyKeys')}</button>
          <button type="button" className={cls} disabled={count < 2} onClick={() => run((c) => reverseKeys(c.all, c.times, from, to))}>{t('reverseKeys')}</button>
          {([0.5, 2] as const).map((k) => <button key={k} type="button" className={cls} disabled={from === to} onClick={() => { if (run((c) => stretchKeys(c.all, c.times, from, k, s.step))) setPick(new Map(chosen.map((c) => [pathKey(c.path), new Set([...c.times].map((x) => Math.round((from + (x - from) * k) / s.step) * s.step))]))); }}>{t(k === 2 ? 'slower' : 'faster')}</button>)}
          <button type="button" className={`${cls} text-bad`} onClick={() => { run((c) => dropKeys(c.all, c.times)); setPick(new Map()); }}>{t('deleteKeys')}</button>
        </>
      )}
      {copied.length > 0 && <button type="button" className={cls} onClick={paste}>{t('pasteKeys')}</button>}
    </div>
  );
}
