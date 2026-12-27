'use client';

import { defaultGraphic, defaultShape, SHAPE_KINDS, type ShapeKind } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { useEditor, useEditorState } from '@/features/editor';
import { TITLE_KEYS, TITLES, type TitleKey } from './presets';

const ICONS: Record<ShapeKind, string> = {
  rectangle: 'M4 6h16v12H4z', ellipse: 'M12 5c5 0 8 3 8 7s-3 7-8 7-8-3-8-7 3-7 8-7z', polygon: 'M12 3l8 4.500v9L12 21l-8-4.500v-9z',
  star: 'M12 3l2.600 6.200 6.700.5-5.100 4.300 1.600 6.500L12 17l-5.800 3.500 1.600-6.500L2.700 9.700l6.700-.5z', line: 'M4 18L20 6', arrow: 'M4 12h14M13 7l6 5-6 5', path: 'M4 19c2-11 5-13 8-13s4 8 8 6',
};

/** Титры, фигуры и перо. Новый титр ложится под плейхед, на дорожку выше картинки. */
export function Titles({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations('titles');
  const s = useEditor();
  const pen = useEditorState((x) => x.pen);
  const addTitle = (k: TitleKey) => {
    const p = TITLES[k];
    const place = { ...('x' in p ? { x: p.x as number } : {}), ...('y' in p ? { y: p.y as number } : {}) };
    // Текст сразу открыт для набора: пример выделен целиком, первая же буква его заменит.
    const content = t(`samples.${k}`);
    const id = s.addGraphic({ text: p.text(content), graphic: p.graphic, ...place });
    if (id) s.write({ id, from: 0, to: content.length });
  };
  const addShape = (k: ShapeKind) => {
    if (k === 'path') { s.write(null); return s.ui.setState({ pen: !pen, selection: new Set() }); }
    s.addGraphic({ shape: defaultShape(k), graphic: defaultGraphic() });
  };
  return (
    <div className="h-full overflow-y-auto p-3">
      <h3 className="pb-1.5 text-sm font-medium">{t('text')}</h3>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-1.5">
        {TITLE_KEYS.map((k) => <li key={k}><button type="button" disabled={readOnly} onClick={() => addTitle(k)} className="w-full truncate rounded bg-raised px-2.5 py-2 text-left hover:bg-raised-hover disabled:opacity-50">{t(`templates.${k}`)}</button></li>)}
      </ul>
      <h3 className="pt-4 pb-1.5 text-sm font-medium">{t('shapes')}</h3>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.500rem,1fr))] gap-1.5">
        {SHAPE_KINDS.map((k) => (
          <li key={k}>
            <button type="button" disabled={readOnly} aria-pressed={k === 'path' ? pen === true : undefined} onClick={() => addShape(k)} className="grid w-full justify-items-center gap-1 rounded bg-raised px-1 py-2 text-xs hover:bg-raised-hover aria-pressed:text-accent disabled:opacity-50">
              <svg viewBox="0 0 24 24" className="size-6 fill-none stroke-current stroke-[1.500]" aria-hidden><path d={ICONS[k]} /></svg><span className="truncate">{t(`kinds.${k}`)}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="pt-3 text-xs text-muted">{t(pen ? 'penHint' : 'addHint')}</p>
    </div>
  );
}
