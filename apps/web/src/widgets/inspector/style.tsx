'use client';

import {
  familyOf, FONT_FAMILIES, FONT_GROUPS, MAX_DECOR, MAX_FONT_BYTES, solid, TEXT_CASES, weightsOf, type Decor, type FontInfo, type Paint, type Plate, type TextStyle,
} from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { addFont, fontKeysOf, loadFont, removeFont, useFonts } from '@/entities/font';
import { useErrorText } from '@/shared/api/use-error-text';
import { FormError } from '@/shared/ui';
import { ColorField, NumberField, Slider } from './controls';

/** done: ползунок отпустили, правку пора сохранить. */
export type Change<T> = (patch: Partial<T>, done: boolean) => void;
type Common = { cancel: () => void; readOnly: boolean };

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[7.500rem_minmax(0,1fr)] items-center gap-x-2 text-sm"><span className="truncate text-muted" title={label}>{label}</span><div className="flex min-w-0 items-center gap-2">{children}</div></div>
);
const SELECT = 'h-7 min-w-0 rounded bg-raised px-1';

export function Num({ label, value, set, cancel, readOnly, min, max, step = 0.1, unit = '', slider, k = 1 }: Common & {
  label: string; value: number; set: (v: number, done: boolean) => void; min: number; max: number; step?: number; unit?: string; slider?: [number, number]; k?: number;
}) {
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const f = { label, value: value * k, disabled: readOnly, step, onDrag: (v: number) => set(v / k, false), onCommit: (v: number) => set(v / k, true), onCancel: cancel };
  return <Row label={label}><NumberField {...f} min={min} max={max} digits={digits} unit={unit} />{slider && <Slider {...f} min={slider[0]} max={slider[1]} />}</Row>;
}
const Toggle = ({ label, on, set, disabled }: { label: string; on: boolean; set: (v: boolean) => void; disabled: boolean }) => (
  <button type="button" aria-pressed={on} disabled={disabled} onClick={() => set(!on)} className="rounded border border-line px-2 py-0.5 text-sm text-muted hover:bg-raised aria-pressed:border-accent aria-pressed:text-text">{label}</button>
);

/** Заливка: цвет или градиент. */
export function PaintField({ label, value, set, cancel, readOnly }: Common & { label: string; value: Paint; set: (p: Paint, done: boolean) => void }) {
  const t = useTranslations('titles');
  const first = value.type === 'solid' ? value.color : value.stops[0]!.color;
  const kind = (type: Paint['type']) => set(type === 'solid' ? solid(first) : { type, angle: value.type === 'solid' ? 90 : value.angle, stops: value.type === 'solid' ? [{ at: 0, color: first }, { at: 1, color: '#f0a83c' }] : value.stops }, true);
  return (
    <>
      <Row label={label}>
        <select aria-label={label} value={value.type} disabled={readOnly} onChange={(e) => kind(e.target.value as Paint['type'])} className={SELECT}>{(['solid', 'linear', 'radial'] as const).map((x) => <option key={x} value={x}>{t(`paints.${x}`)}</option>)}</select>
        {value.type === 'solid' && <ColorField label={label} value={value.color} disabled={readOnly} onDrag={(c) => set(solid(c), false)} onCommit={(c) => set(solid(c), true)} onCancel={cancel} />}
      </Row>
      {value.type !== 'solid' && (
        <>
          {value.stops.map((p, i) => {
            const put = (patch: Partial<typeof p>, done: boolean) => set({ ...value, stops: value.stops.map((q, k) => (k === i ? { ...q, ...patch } : q)) }, done);
            const name = t('stop', { n: i + 1 });
            return (
              <Row key={i} label={name}>
                <ColorField label={name} value={p.color} disabled={readOnly} onDrag={(color) => put({ color }, false)} onCommit={(color) => put({ color }, true)} onCancel={cancel} />
                <NumberField label={t('stopAt', { n: i + 1 })} value={p.at * 100} min={0} max={100} step={1} digits={0} unit="%" disabled={readOnly} onDrag={(v) => put({ at: v / 100 }, false)} onCommit={(v) => put({ at: v / 100 }, true)} onCancel={cancel} />
                {!readOnly && value.stops.length > 2 && <button type="button" aria-label={t('removeStop', { n: i + 1 })} onClick={() => set({ ...value, stops: value.stops.filter((_, k) => k !== i) }, true)} className="px-1 text-muted hover:text-bad">×</button>}
              </Row>
            );
          })}
          {!readOnly && value.stops.length < 8 && <button type="button" onClick={() => set({ ...value, stops: [...value.stops, { at: 0.5, color: '#ffffff' }].sort((a, b) => a.at - b.at) }, true)} className="justify-self-start text-sm text-muted underline hover:text-text">{t('addStop')}</button>}
          {value.type === 'linear' && <Num label={t('angle')} value={value.angle} set={(angle, done) => set({ ...value, angle }, done)} cancel={cancel} readOnly={readOnly} min={-360} max={360} step={1} unit="°" slider={[-180, 180]} />}
        </>
      )}
    </>
  );
}

/** Шрифт, начертание, размер, расстояния и заливка (TX-02, TX-03, TX-05). */
export function StyleFields({ workspaceId, style, change, cancel, readOnly }: Common & { workspaceId: string; style: TextStyle; change: Change<TextStyle> }) {
  const t = useTranslations('titles');
  const own = useFonts(workspaceId);
  const base = { cancel, readOnly };
  const mine = own.data?.find((f) => `u:${f.id}` === style.font);
  const family = familyOf(style.font);
  const axes = Object.entries((mine?.axes ?? family?.files.find((f) => !!f.italic === style.italic)?.axes ?? family?.files[0]?.axes ?? {}) as Record<string, [number, number, number]>).filter(([k]) => k !== 'wght' && k !== 'ital' && k !== 'slnt');
  const weights = mine && !mine.axes.wght ? [] : weightsOf(style.font);
  return (
    <>
      <FontPicker workspaceId={workspaceId} value={style.font} own={own.data ?? []} readOnly={readOnly} onDrag={(font) => change({ font }, false)} onCommit={(font) => change({ font, axes: undefined } as Partial<TextStyle>, true)} onCancel={cancel} />
      {style.font.startsWith('u:') && own.data && !mine && <p className="text-sm text-bad">{t('fontLost')}</p>}
      {mine && !(mine.cyrillic && mine.kyrgyz) && <p className="text-sm text-accent">{t(mine.cyrillic ? 'noKyrgyz' : 'noCyrillic')}</p>}
      {weights.length > 1 && (
        <Row label={t('weight')}>
          <select aria-label={t('weight')} value={weights.reduce((a, b) => (Math.abs(b - style.weight) < Math.abs(a - style.weight) ? b : a))} disabled={readOnly} onChange={(e) => change({ weight: Number(e.target.value) }, true)} className={SELECT}>{weights.map((w) => <option key={w} value={w}>{t(`weights.w${w}`)}</option>)}</select>
        </Row>
      )}
      <div className="flex flex-wrap gap-1">
        <Toggle label={t('italic')} on={style.italic} disabled={readOnly} set={(italic) => change({ italic }, true)} />
        <Toggle label={t('underline')} on={!!style.underline} disabled={readOnly} set={(underline) => change({ underline }, true)} />
        <Toggle label={t('kerning')} on={style.kerning} disabled={readOnly} set={(kerning) => change({ kerning }, true)} />
        <Toggle label={t('ligatures')} on={style.ligatures} disabled={readOnly} set={(ligatures) => change({ ligatures }, true)} />
      </div>
      <Num {...base} label={t('size')} value={style.size} set={(size, done) => change({ size }, done)} min={0.5} max={500} unit="%" slider={[1, 40]} />
      <Num {...base} label={t('tracking')} value={style.tracking} set={(tracking, done) => change({ tracking }, done)} min={-500} max={5000} step={1} slider={[-100, 500]} />
      <Row label={t('case')}>
        <select aria-label={t('case')} value={style.case} disabled={readOnly} onChange={(e) => change({ case: e.target.value as TextStyle['case'] }, true)} className={SELECT}>{TEXT_CASES.map((c) => <option key={c} value={c}>{t(`cases.${c}`)}</option>)}</select>
      </Row>
      {axes.map(([tag, [lo, normal, hi]]) => {
        const known = ['wdth', 'opsz', 'GRAD', 'SOFT', 'WONK', 'CASL', 'CRSV', 'MONO'].includes(tag);
        return <Num key={tag} {...base} label={known ? t(`axes.${tag as 'wdth'}`) : tag} value={style.axes?.[tag] ?? normal} set={(v, done) => change({ axes: { ...style.axes, [tag]: v } }, done)} min={lo} max={hi} step={hi - lo > 5 ? 1 : 0.01} slider={[lo, hi]} />;
      })}
      <PaintField {...base} label={t('fill')} value={style.fill} set={(fill, done) => change({ fill }, done)} />
    </>
  );
}

/** Образец показывает шрифт им самим. Файл едет, только когда строка попала на экран. */
const shown = new Map<string, Promise<unknown>>();
function Sample({ workspaceId, id, name }: { workspaceId: string; id: string; name: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const face = `sample-${id.replace(':', '-')}`;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let on = true;
    const o = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      o.disconnect();
      let job = shown.get(id);
      if (!job) shown.set(id, (job = loadFont(workspaceId, id.startsWith('g:') ? `${id}/0` : id).then((b) => new FontFace(face, b).load()).then((f) => document.fonts.add(f)).catch(() => shown.delete(id))));
      void job.then(() => on && setReady(true));
    });
    o.observe(el.current!);
    return () => { on = false; o.disconnect(); };
  }, [workspaceId, id, face]);
  return <span ref={el} className="truncate" style={ready ? { fontFamily: `"${face}", sans-serif` } : undefined}>{name}</span>;
}

function FontPicker({ workspaceId, value, own, readOnly, onDrag, onCommit, onCancel }: { workspaceId: string; value: string; own: FontInfo[]; readOnly: boolean; onDrag: (f: string) => void; onCommit: (f: string) => void; onCancel: () => void }) {
  const t = useTranslations('titles');
  const errorText = useErrorText();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = () => queries.invalidateQueries({ queryKey: fontKeysOf(workspaceId) });
  const name = own.find((f) => `u:${f.id}` === value) ? label(own.find((f) => `u:${f.id}` === value)!) : (familyOf(value)?.name ?? t('unknownFont'));
  const q = search.trim().toLowerCase();
  const upload = async (files: FileList) => {
    setError(null);
    for (const f of files) {
      if (f.size > MAX_FONT_BYTES) { setError(t('fontTooBig')); continue; }
      try {
        const made = await addFont(workspaceId, new Blob([await f.arrayBuffer()]));
        await refresh();
        if (files.length === 1) onCommit(`u:${made.id}`);
      } catch (e) {
        setError(errorText(e));
      }
    }
  };
  const leave = () => { clearTimeout(hover.current); onCancel(); };
  useEffect(() => () => clearTimeout(hover.current), []);
  const item = (id: string, text: string, extra?: ReactNode) => (
    <li key={id} className="flex" onPointerEnter={() => { clearTimeout(hover.current); if (!readOnly) hover.current = setTimeout(() => onDrag(id), 250); }}>
      <button type="button" aria-pressed={id === value} onClick={() => { clearTimeout(hover.current); onCommit(id); setOpen(false); }} className="flex min-w-0 flex-1 px-2 py-1 text-left text-base hover:bg-raised aria-pressed:text-accent"><Sample workspaceId={workspaceId} id={id} name={text} /></button>
      {extra}
    </li>
  );
  return (
    <div className="grid gap-1">
      <Row label={t('font')}><button type="button" aria-expanded={open} disabled={readOnly} onClick={() => setOpen(!open)} className="h-7 min-w-0 flex-1 truncate rounded bg-raised px-2 text-left hover:bg-raised-hover">{name}</button></Row>
      {open && (
        <div className="grid gap-1.5 rounded border border-line p-1.5">
          <input type="search" autoFocus aria-label={t('findFont')} placeholder={t('findFont')} value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 rounded border border-line bg-bg px-2 text-sm" />
          <ul className="max-h-64 overflow-y-auto" onPointerLeave={leave}>
            {own.some((f) => label(f).toLowerCase().includes(q)) && <li className="px-2 pt-1 text-xs text-muted">{t('fontGroups.own')}</li>}
            {own.filter((f) => label(f).toLowerCase().includes(q)).map((f) => item(`u:${f.id}`, label(f), !readOnly && <button type="button" aria-label={t('removeFont', { name: label(f) })} title={t('removeFont', { name: label(f) })} onClick={() => void removeFont(workspaceId, f.id).then(refresh, (e) => setError(errorText(e)))} className="px-2 text-muted hover:text-bad">×</button>))}
            {FONT_GROUPS.map((g) => {
              const list = FONT_FAMILIES.filter((f) => f.group === g && f.name.toLowerCase().includes(q));
              return list.length > 0 && [<li key={g} className="px-2 pt-1 text-xs text-muted">{t(`fontGroups.${g}`)}</li>, ...list.map((f) => item(`g:${f.id}`, f.name))];
            })}
          </ul>
          <button type="button" onClick={() => input.current!.click()} className="justify-self-start text-sm text-muted underline hover:text-text">{t('uploadFont')}</button>
          <input ref={input} type="file" accept=".ttf,.otf,.woff,.woff2" multiple hidden onChange={(e) => { const f = e.target.files; if (f?.length) void upload(f).finally(() => { if (input.current) input.current.value = ''; }); }} />
        </div>
      )}
      <FormError>{error}</FormError>
    </div>
  );
}
const label = (f: FontInfo) => (f.style && f.style !== 'Regular' ? `${f.name} ${f.style}` : f.name);

/** До десяти обводок и теней (TX-03). */
export function DecorFields({ decor, set, cancel, readOnly }: Common & { decor: Decor[]; set: (d: Decor[], done: boolean) => void }) {
  const t = useTranslations('titles');
  const base = { cancel, readOnly };
  return (
    <>
      {decor.map((d, i) => {
        const put = (patch: Partial<Decor>, done: boolean) => set(decor.map((x, k) => (k === i ? ({ ...x, ...patch } as Decor) : x)), done);
        const move = (by: number) => { const next = [...decor]; next.splice(i + by, 0, ...next.splice(i, 1)); set(next, true); };
        return (
          <div key={i} className="grid gap-1 rounded bg-raised/40 p-2">
            <div className="flex items-center gap-1 text-sm">
              <span className="flex-1">{t(`decors.${d.type}`)}</span>
              {!readOnly && i > 0 && <button type="button" aria-label={t('up')} title={t('up')} onClick={() => move(-1)} className="px-1.5 text-muted hover:text-text">↑</button>}
              {!readOnly && i < decor.length - 1 && <button type="button" aria-label={t('down')} title={t('down')} onClick={() => move(1)} className="px-1.5 text-muted hover:text-text">↓</button>}
              {!readOnly && <button type="button" aria-label={t('remove')} title={t('remove')} onClick={() => set(decor.filter((_, k) => k !== i), true)} className="px-1.5 text-muted hover:text-bad">×</button>}
            </div>
            {d.type === 'stroke' ? (
              <>
                <Num {...base} label={t('width')} value={d.width} set={(width, done) => put({ width }, done)} min={0} max={100} step={0.05} unit="%" slider={[0, 5]} />
                <PaintField {...base} label={t('color')} value={d.paint} set={(paint, done) => put({ paint }, done)} />
              </>
            ) : (
              <>
                <Row label={t('color')}><ColorField label={t('color')} value={d.color} disabled={readOnly} onDrag={(color) => put({ color }, false)} onCommit={(color) => put({ color }, true)} onCancel={cancel} /></Row>
                <Num {...base} label={t('distance')} value={d.distance} set={(distance, done) => put({ distance }, done)} min={-200} max={200} step={0.05} unit="%" slider={[0, 10]} />
                <Num {...base} label={t('angle')} value={d.angle} set={(angle, done) => put({ angle }, done)} min={-360} max={360} step={1} unit="°" slider={[-180, 180]} />
                <Num {...base} label={t('blur')} value={d.blur} set={(blur, done) => put({ blur }, done)} min={0} max={100} step={0.05} unit="%" slider={[0, 10]} />
                <Num {...base} label={t('spread')} value={d.spread} set={(spread, done) => put({ spread }, done)} min={0} max={100} step={0.05} unit="%" slider={[0, 5]} />
              </>
            )}
            <Num {...base} label={t('opacity')} value={d.opacity} k={100} set={(opacity, done) => put({ opacity }, done)} min={0} max={100} step={1} unit="%" slider={[0, 100]} />
          </div>
        );
      })}
      {!readOnly && decor.length < MAX_DECOR && (
        <div className="flex gap-3 text-sm">
          <button type="button" onClick={() => set([...decor, { type: 'stroke', width: 0.4, paint: solid('#000000'), opacity: 1 }], true)} className="text-muted underline hover:text-text">{t('addStroke')}</button>
          <button type="button" onClick={() => set([...decor, { type: 'shadow', color: '#000000', opacity: 0.6, distance: 0.6, angle: 45, blur: 1, spread: 0 }], true)} className="text-muted underline hover:text-text">{t('addShadow')}</button>
        </div>
      )}
    </>
  );
}

export function PlateFields({ plate, set, cancel, readOnly }: Common & { plate: Plate | null; set: (p: Plate | null, done: boolean) => void }) {
  const t = useTranslations('titles');
  const base = { cancel, readOnly };
  const on = <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!plate} disabled={readOnly} onChange={(e) => set(e.target.checked ? { paint: solid('#101010'), opacity: 0.8, padX: 2, padY: 1, radius: 1, mode: 'block' } : null, true)} className="size-4 accent-accent" />{t('plateOn')}</label>;
  if (!plate) return on;
  const put = (patch: Partial<Plate>, done: boolean) => set({ ...plate, ...patch }, done);
  return (
    <>
      {on}
      <Row label={t('plateMode')}><select aria-label={t('plateMode')} value={plate.mode} disabled={readOnly} onChange={(e) => put({ mode: e.target.value as Plate['mode'] }, true)} className={SELECT}>{(['block', 'lines'] as const).map((m) => <option key={m} value={m}>{t(`plateModes.${m}`)}</option>)}</select></Row>
      <PaintField {...base} label={t('fill')} value={plate.paint} set={(paint, done) => put({ paint }, done)} />
      <Num {...base} label={t('opacity')} value={plate.opacity} k={100} set={(opacity, done) => put({ opacity }, done)} min={0} max={100} step={1} unit="%" slider={[0, 100]} />
      <Num {...base} label={t('padX')} value={plate.padX} set={(padX, done) => put({ padX }, done)} min={0} max={100} unit="%" slider={[0, 10]} />
      <Num {...base} label={t('padY')} value={plate.padY} set={(padY, done) => put({ padY }, done)} min={0} max={100} unit="%" slider={[0, 10]} />
      <Num {...base} label={t('radius')} value={plate.radius} set={(radius, done) => put({ radius }, done)} min={0} max={100} unit="%" slider={[0, 10]} />
    </>
  );
}
