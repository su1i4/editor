'use client';

import {
  ANIM_EASINGS, ANIM_ORDERS, ANIM_UNITS, IN_PRESET_KEYS, LOOP_PRESET_KEYS, loopAnim, presetAnim, runsOf, solid, type Anim, type Graphic, type InPresetKey, type Item, type LoopPresetKey, type Shape, type TextBlock, type TextStyle,
} from '@editor/schema';
import { editGraphic, editShape, editText } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { useEditor, useEditorState } from '@/features/editor';
import { DecorFields, Num, PaintField, PlateFields, Row, StyleFields } from './style';

const SELECT = 'h-7 min-w-0 rounded bg-raised px-1';

export function TextFields({ item, workspaceId, readOnly }: { item: Item; workspaceId: string; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const writing = useEditorState((x) => (x.writing?.id === item.id ? x.writing : null));
  const text = item.text!;
  // Выделили кусок на мониторе: стиль меняется только у него.
  const range = writing && writing.to > writing.from ? { from: writing.from, to: writing.to } : undefined;
  const runs = runsOf(text);
  const style = range ? (runs.find((r) => range.from < r.to) ?? runs.at(-1)!).style : text.style;
  const ids = [item.id];
  const change = (patch: Partial<TextStyle>, done: boolean) => { const args = { ids, style: patch, ...(range ? { range } : {}) }; if (done) s.settle(editText, args); else s.tweak(editText, args); };
  const block = (patch: Partial<Pick<TextBlock, 'align' | 'leading' | 'gap' | 'width'>>, done: boolean) => { const args = { ids, block: patch }; if (done) s.settle(editText, args); else s.tweak(editText, args); };
  const cancel = () => void s.settle(null);
  const base = { cancel, readOnly };
  return (
    <>
      <ContentField key={item.id} item={item} readOnly={readOnly} />
      <p className="text-xs text-muted">{t(range ? 'rangeHint' : 'typeHint')}</p>
      <StyleFields {...base} workspaceId={workspaceId} style={style} change={change} />
      <Row label={t('align')}>
        {(['left', 'center', 'right', 'justify'] as const).map((a) => (
          <button key={a} type="button" title={t(`aligns.${a}`)} aria-label={t(`aligns.${a}`)} aria-pressed={text.align === a} disabled={readOnly} onClick={() => block({ align: a }, true)} className="grid size-7 place-items-center rounded text-muted hover:bg-raised aria-pressed:bg-raised aria-pressed:text-text">
            <svg viewBox="0 0 16 16" className="size-4 stroke-current stroke-[1.500]" aria-hidden><path d={{ left: 'M2 4h12M2 8h7M2 12h10', center: 'M2 4h12M4.500 8h7M3 12h10', right: 'M2 4h12M7 8h7M4 12h10', justify: 'M2 4h12M2 8h12M2 12h12' }[a]} /></svg>
          </button>
        ))}
      </Row>
      <Num {...base} label={t('leading')} value={text.leading} k={100} set={(leading, done) => block({ leading }, done)} min={30} max={500} step={1} unit="%" slider={[70, 250]} />
      <Num {...base} label={t('gap')} value={text.gap ?? 0} k={100} set={(gap, done) => block({ gap }, done)} min={0} max={500} step={1} unit="%" slider={[0, 200]} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={text.width !== null} disabled={readOnly} onChange={(e) => block({ width: e.target.checked ? Math.min(1000, (s.sequence.width / s.sequence.height) * 80) : null }, true)} className="size-4 accent-accent" />{t('wrap')}</label>
      {text.width !== null && <Num {...base} label={t('blockWidth')} value={text.width} set={(width, done) => block({ width }, done)} min={1} max={1000} unit="%" slider={[5, 200]} />}
    </>
  );
}

/** Текст титра. Сохраняется одним шагом, когда набор остановился. */
function ContentField({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const el = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const content = item.text!.content;
  useEffect(() => { if (el.current && document.activeElement !== el.current) el.current.value = content; }, [content]);
  const save = () => { clearTimeout(timer.current); const v = el.current!.value; if (v !== s.sequence.items[item.id]?.text?.content) s.settle(editText, { ids: [item.id], content: v }); };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <textarea
      ref={el} aria-label={t('content')} defaultValue={content} disabled={readOnly} rows={3} maxLength={20_000} className="w-full resize-y rounded border border-line bg-bg px-2 py-1.5"
      onChange={(e) => { s.tweak(editText, { ids: [item.id], content: e.target.value }); clearTimeout(timer.current); timer.current = setTimeout(save, 900); }} onBlur={save}
    />
  );
}

export function ShapeFields({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const shape = item.shape!;
  const put = (patch: Partial<Omit<Shape, 'kind'>>, done: boolean) => { const args = { ids: [item.id], patch }; if (done) s.settle(editShape, args); else s.tweak(editShape, args); };
  const base = { cancel: () => void s.settle(null), readOnly };
  const drawn = shape.kind === 'line' || shape.kind === 'arrow';
  const check = (label: string, on: boolean, set: (v: boolean) => void) => <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on} disabled={readOnly} onChange={(e) => set(e.target.checked)} className="size-4 accent-accent" />{label}</label>;
  return (
    <>
      {shape.kind !== 'path' && <Num {...base} label={t('width')} value={shape.width} set={(width, done) => put({ width }, done)} min={0} max={1000} unit="%" slider={[0, 180]} />}
      {shape.kind !== 'path' && <Num {...base} label={t('height')} value={shape.height} set={(height, done) => put({ height }, done)} min={0} max={1000} unit="%" slider={[0, 100]} />}
      {shape.kind === 'rectangle' && <Num {...base} label={t('radius')} value={shape.radius ?? 0} set={(radius, done) => put({ radius }, done)} min={0} max={500} unit="%" slider={[0, 30]} />}
      {(shape.kind === 'polygon' || shape.kind === 'star') && <Num {...base} label={t(shape.kind === 'star' ? 'rays' : 'corners')} value={shape.sides ?? 5} set={(sides, done) => put({ sides: Math.round(sides) }, done)} min={3} max={60} step={1} slider={[3, 24]} />}
      {shape.kind === 'star' && <Num {...base} label={t('inner')} value={shape.inner ?? 0.5} k={100} set={(inner, done) => put({ inner }, done)} min={0} max={100} step={1} unit="%" slider={[0, 100]} />}
      {shape.kind === 'path' && <p className="text-xs text-muted">{t('pathHint')}</p>}
      {shape.kind === 'path' && check(t('closed'), !!shape.closed, (closed) => put({ closed, ...(closed && !shape.fill ? { fill: solid('#f0a83c') } : {}) }, true))}
      {!drawn && check(t('fillOn'), !!shape.fill, (on) => put({ fill: on ? solid('#f0a83c') : null }, true))}
      {!drawn && shape.fill && <PaintField {...base} label={t('fill')} value={shape.fill} set={(fill, done) => put({ fill }, done)} />}
      {!drawn && check(t('lineOn'), !!shape.line, (on) => put({ line: on ? { width: 0.8, paint: solid('#ffffff'), cap: 'round' } : null }, true))}
      {shape.line && (
        <>
          <Num {...base} label={t('lineWidth')} value={shape.line.width} set={(width, done) => put({ line: { ...shape.line!, width } }, done)} min={0} max={100} step={0.05} unit="%" slider={[0, 5]} />
          <PaintField {...base} label={t('lineColor')} value={shape.line.paint} set={(paint, done) => put({ line: { ...shape.line!, paint } }, done)} />
          <Num {...base} label={t('dash')} value={shape.line.dash ?? 0} set={(dash, done) => put({ line: { ...shape.line!, dash } }, done)} min={0} max={100} unit="%" slider={[0, 10]} />
          <Row label={t('cap')}><select aria-label={t('cap')} value={shape.line.cap} disabled={readOnly} onChange={(e) => put({ line: { ...shape.line!, cap: e.target.value as 'butt' } }, true)} className={SELECT}>{(['butt', 'round'] as const).map((c) => <option key={c} value={c}>{t(`caps.${c}`)}</option>)}</select></Row>
        </>
      )}
      {shape.kind === 'arrow' && shape.head && (
        <>
          {check(t('headStart'), shape.head.start, (start) => put({ head: { ...shape.head!, start } }, true))}
          {check(t('headEnd'), shape.head.end, (end) => put({ head: { ...shape.head!, end } }, true))}
          <Num {...base} label={t('headSize')} value={shape.head.size} set={(size, done) => put({ head: { ...shape.head!, size } }, done)} min={1} max={20} slider={[1, 12]} />
        </>
      )}
    </>
  );
}

/** Обводки, тени, подложка и вырез. */
export function LookFields({ item, part, readOnly }: { item: Item; part: 'decor' | 'plate'; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const g = item.graphic!;
  const put = (patch: Partial<Omit<Graphic, 'anim'>>, done: boolean) => { const args = { ids: [item.id], patch }; if (done) s.settle(editGraphic, args); else s.tweak(editGraphic, args); };
  const base = { cancel: () => void s.settle(null), readOnly };
  if (part === 'decor') return <DecorFields {...base} decor={g.decor} set={(decor, done) => put({ decor }, done)} />;
  return (
    <>
      <PlateFields {...base} plate={g.plate} set={(plate, done) => put({ plate }, done)} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={g.knockout} disabled={readOnly} onChange={(e) => put({ knockout: e.target.checked }, true)} className="size-4 accent-accent" />{t('knockout')}</label>
    </>
  );
}

/** Появление, уход и повтор (TX-06). Наведение проигрывает пресет на кадре. */
export function AnimFields({ item, readOnly }: { item: Item; readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const { anim } = item.graphic!;
  const show = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const back = useRef<number | null>(null);
  const stop = () => {
    clearInterval(show.current);
    show.current = undefined;
    if (back.current !== null) { s.settle(null); s.seek(back.current); back.current = null; }
  };
  useEffect(() => () => clearInterval(show.current), []);
  const put = (side: 'in' | 'out' | 'loop', a: Anim | null, done: boolean) => { const args = { ids: [item.id], anim: { [side]: a } }; if (done) s.settle(editGraphic, args); else s.tweak(editGraphic, args); };
  const play = (side: 'in' | 'out' | 'loop', a: Anim) => {
    stop();
    if (readOnly || s.state.playing.program) return;
    back.current = s.frame;
    put(side, a, false);
    const [from, length] = side === 'out' ? [item.start + item.duration - a.duration, a.duration] : [item.start, Math.min(item.duration, a.duration)];
    const at = performance.now();
    show.current = setInterval(() => s.seek(from + (((performance.now() - at) * 240) % (length + 96_000)), 'program', false), 50);
  };
  return (
    <>
      {(['in', 'out', 'loop'] as const).map((side) => {
        const a = anim[side];
        const list = side === 'loop' ? LOOP_PRESET_KEYS : IN_PRESET_KEYS;
        const make = (p: string) => (side === 'loop' ? loopAnim(p as LoopPresetKey) : presetAnim(p as InPresetKey));
        const edit = (patch: Partial<Anim>, done: boolean) => put(side, { ...a!, ...patch }, done);
        const base = { cancel: () => void s.settle(null), readOnly };
        const name = (p: string) => t((side === 'loop' ? `loops.${p}` : `presets.${p}`) as 'presets.fade');
        return (
          <details key={side} className="group rounded bg-raised/40" open={!!a}>
            <summary className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-sm"><span className="flex-1">{t(`sides.${side}`)}</span><span className="text-muted">{a ? name(a.preset) : t('none')}</span></summary>
            <div className="grid gap-1 px-2 pb-2">
              <ul className="grid max-h-44 grid-cols-2 gap-0.5 overflow-y-auto" onPointerLeave={stop}>
                <li><button type="button" aria-pressed={!a} disabled={readOnly} onClick={() => { stop(); put(side, null, true); }} className="w-full truncate rounded px-2 py-1 text-left text-sm hover:bg-raised aria-pressed:text-accent">{t('none')}</button></li>
                {list.map((p) => (
                  <li key={p} onPointerEnter={() => play(side, make(p))}>
                    <button type="button" title={name(p)} aria-pressed={a?.preset === p} disabled={readOnly} onClick={() => { stop(); put(side, a ? { ...make(p), duration: a.duration } : { ...make(p), duration: Math.min(make(p).duration, Math.max(s.step, Math.floor(item.duration / 2))) }, true); }} className="w-full truncate rounded px-2 py-1 text-left text-sm hover:bg-raised aria-pressed:text-accent">{name(p)}</button>
                  </li>
                ))}
              </ul>
              {a && (
                <>
                  <Row label={t('unit')}><select aria-label={t('unit')} value={a.unit} disabled={readOnly || !item.text} onChange={(e) => edit({ unit: e.target.value as Anim['unit'], ...(a.delay === 0 && side !== 'loop' ? { delay: 0.25 } : {}) }, true)} className={SELECT}>{ANIM_UNITS.map((u) => <option key={u} value={u}>{t(`units.${u}`)}</option>)}</select></Row>
                  {a.unit !== 'block' && <Row label={t('order')}><select aria-label={t('order')} value={a.order} disabled={readOnly} onChange={(e) => edit({ order: e.target.value as Anim['order'] }, true)} className={SELECT}>{ANIM_ORDERS.map((o) => <option key={o} value={o}>{t(`orders.${o}`)}</option>)}</select></Row>}
                  <Num {...base} label={t(side === 'loop' ? 'period' : 'duration')} value={a.duration / 240_000} set={(v, done) => edit({ duration: Math.max(s.step, Math.round(v * 240_000)) }, done)} min={0.04} max={60} step={0.05} unit={t('sec')} slider={[0.1, 5]} />
                  {a.unit !== 'block' && <Num {...base} label={t('delay')} value={a.delay} k={100} set={(delay, done) => edit({ delay }, done)} min={0} max={100} step={1} unit="%" slider={[0, 100]} />}
                  {side !== 'loop' && <Row label={t('easing')}><select aria-label={t('easing')} value={a.easing} disabled={readOnly} onChange={(e) => edit({ easing: e.target.value }, true)} className={SELECT}>{ANIM_EASINGS.map((o) => <option key={o} value={o}>{t(`easings.${o}`)}</option>)}</select></Row>}
                  <Num {...base} label={t('strength')} value={a.strength} k={100} set={(strength, done) => edit({ strength }, done)} min={0} max={500} step={1} unit="%" slider={[0, 200]} />
                </>
              )}
            </div>
          </details>
        );
      })}
    </>
  );
}
