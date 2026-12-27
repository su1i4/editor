'use client';

import { valueAt, type Effect, type Item, type Tick } from '@editor/schema';
import { curveTable } from '@editor/engine';
import { setMany, setProperty } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useEditor } from '@/features/editor';
import { Button } from '@/shared/ui';
import { canPick, NumberField, pickColor, Slider, WheelField } from './controls';

type Props = { item: Item; effect: Effect; t: Tick; readOnly: boolean };
type P = { x: number; y: number };
const ZONES = ['shadows', 'mids', 'highlights', 'offset'] as const;

/** Четыре колеса рядом, как на пульте колориста. Ключи и точные числа лежат ниже обычными строками. */
export function Wheels({ item, effect: e, t: now, readOnly }: Props) {
  const t = useTranslations('look');
  const s = useEditor();
  const edit = (name: string) => {
    const args = (value: unknown) => ({ ids: [item.id], path: ['effects', e.id, 'params', name], value, at: item.start + now });
    return { disabled: readOnly, onDrag: (v: unknown) => s.tweak(setProperty, args(v)), onCommit: (v: unknown) => void s.settle(setProperty, args(v)), onCancel: () => void s.settle(null) };
  };
  const read = (name: string, none: unknown) => { const a = e.params[name]; return a ? valueAt(a, now) : none; };
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(6rem,1fr))] gap-3 py-1 pl-7">
      {ZONES.map((z) => {
        const level = { ...edit(`${z}Level`), label: t(`params.${z}Level`), value: read(`${z}Level`, 0) as number, min: -100, max: 100, step: 1 };
        return (
          <div key={z} className="grid justify-items-center gap-1 text-sm">
            <span className="text-muted">{t(`params.${z}`)}</span>
            <WheelField {...edit(z)} label={t(`params.${z}`)} value={read(z, { x: 0.5, y: 0.5 }) as P} />
            <Slider {...level} />
            <NumberField {...level} digits={0} />
          </div>
        );
      })}
    </div>
  );
}

const hsv = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const hi = Math.max(r, g, b);
  const d = hi - Math.min(r, g, b);
  const h = d === 0 ? 0 : hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return { h: ((h / 6) % 1 + 1) % 1, s: hi ? d / hi : 0, y: 0.2126 * r + 0.7152 * g + 0.0722 * b };
};

/** Пипетка кривых HSL: ставит точку на выбранный цвет и две опоры рядом, чтобы соседние цвета не поехали (CC-13). */
export function CurvePicker({ item, effect: e, t: now, readOnly, curve, axis }: Props & { curve: string; axis: 'hue' | 'luma' | 'sat' }) {
  const t = useTranslations('look');
  const s = useEditor();
  if (!canPick() || readOnly) return null;
  const pick = async () => {
    const hex = await pickColor();
    if (!hex) return;
    const c = hsv(hex);
    if (axis === 'hue' && c.s < 0.05) return s.inform('greyPicked');
    const points = valueAt(e.params[curve]!, now) as P[];
    const table = curveTable(points, axis === 'hue');
    const at = axis === 'hue' ? c.h : axis === 'luma' ? c.y : c.s;
    const add = [-0.08, 0, 0.08].map((d) => (axis === 'hue' ? (at + d + 1) % 1 : at + d)).filter((x) => x > 0.005 && x < 0.995 && points.every((p) => Math.abs(p.x - x) > 0.02));
    if (!add.length || points.length + add.length > 16) return s.inform('pointExists');
    const value = [...points, ...add.map((x) => ({ x, y: table[Math.round(x * 255)]! }))].sort((a, b) => a.x - b.x);
    s.run(setProperty, { ids: [item.id], path: ['effects', e.id, 'params', curve], value, at: item.start + now });
  };
  return <div className="pl-7"><Button variant="quiet" onClick={() => void pick()}>{t('curvePick')}</Button></div>;
}

/** Пипетка вторичной коррекции: диапазоны вокруг взятого цвета (CC-15). */
export function RangePicker({ item, effect: e, t: now, readOnly }: Props) {
  const t = useTranslations('look');
  const s = useEditor();
  if (!canPick() || readOnly) return null;
  const pick = async () => {
    const hex = await pickColor();
    if (!hex) return;
    const c = hsv(hex);
    const pct = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100);
    // У серого тона нет: выбираем его по яркости и малой насыщенности.
    const grey = c.s < 0.08;
    const values = {
      hue: Math.round(c.h * 360), hueWidth: grey ? 360 : 40, hueSoft: 20, satLow: grey ? 0 : pct(c.s - 0.3), satHigh: grey ? 15 : pct(c.s + 0.4), satSoft: 10, lumaLow: pct(c.y - 0.35), lumaHigh: pct(c.y + 0.35), lumaSoft: 10,
    };
    s.run(setMany, { ids: [item.id], at: item.start + now, values: Object.entries(values).map(([k, value]) => ({ path: ['effects', e.id, 'params', k], value })) });
  };
  return <div className="pl-7"><Button variant="quiet" onClick={() => void pick()}>{t('rangePick')}</Button></div>;
}
