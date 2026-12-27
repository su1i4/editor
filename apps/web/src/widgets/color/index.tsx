'use client';

import { MAX_GRADES, MAX_STILLS, type Item } from '@editor/schema';
import { addGrade, addStill, applyGrade, gradeOf, newEffect, removeGrade, removeStill, renameStill, useGrade as switchGrade } from '@editor/timeline';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import { pixelsOf, takeFrame, useEditor, useEditorState, useSequence } from '@/features/editor';
import { Button, Menu } from '@/shared/ui';
import { matchColor } from './match-color.mjs';

const wide = '(color-gamut: p3)';
const useWideScreen = () => useSyncExternalStore((f) => { const m = matchMedia(wide); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, () => matchMedia(wide).matches, () => false);

/** Вкладка «Цвет»: версии цветокоррекции, согласование с эталоном, галерея и показ на экране. */
export function ColorPanel({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations('look');
  const s = useEditor();
  const { doc, sequence } = useSequence();
  const selection = useEditorState((x) => x.selection);
  const view = useEditorState((x) => x.view);
  const reference = useEditorState((x) => x.reference);
  const screen = useWideScreen();
  const [busy, setBusy] = useState(false);
  const clips = [...selection].map((i) => sequence.items[i]).filter((i): i is Item => !!i && sequence.tracks[i.trackId]?.kind === 'video');
  const item = clips[0];
  const locked = readOnly || !item || !!sequence.tracks[item.trackId]?.locked;
  const work = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch (e) { console.error(e); s.inform('frameFailed'); } finally { setBusy(false); } };

  const hold = () => work(async () => {
    const c = await takeFrame(s, { width: 1920 });
    s.setReference({ url: URL.createObjectURL(await c.convertToBlob()), name: sequence.name, split: 0.5, on: true });
  });
  /** Колёса ставим последними в цветокоррекции: они доводят то, что уже сделано. Прежний подбор заменяем. */
  const match = () => work(async () => {
    if (!item || !reference) return;
    const image = await createImageBitmap(await (await fetch(reference.url)).blob());
    const want = new OffscreenCanvas(320, Math.max(2, Math.round((320 * image.height) / image.width)));
    want.getContext('2d')!.drawImage(image, 0, 0, want.width, want.height);
    image.close();
    const grade = gradeOf(item);
    const last = grade.effects.at(-1);
    const keep = last?.type === 'wheels' && !Object.values(last.params).some((p) => p.keys?.length) ? grade.effects.slice(0, -1) : grade.effects;
    const kept = new Set(keep.map((e) => e.id));
    const own = new Set(grade.effects.map((e) => e.id));
    const got = pixelsOf(await takeFrame(s, { width: 320, only: { item, effects: (l) => l.filter((e) => !own.has(e.id) || kept.has(e.id)) } }));
    const wheels = newEffect('wheels', 'match', 1);
    for (const [k, value] of Object.entries(matchColor(got, pixelsOf(want)))) wheels.params[k] = { value };
    const used = new Set(keep.flatMap((e) => e.maskIds));
    s.run(applyGrade, { ids: [item.id], effects: [...keep, wheels], masks: grade.masks.filter((m) => used.has(m.id)) });
  });
  const save = () => work(async () => {
    if (!item) return;
    const c = await takeFrame(s, { width: 240 });
    let thumb = '';
    // Картинка хранится в проекте, поэтому она должна быть совсем маленькой.
    for (const quality of [0.75, 0.5, 0.3, 0.1]) {
      const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality })).arrayBuffer());
      thumb = `data:image/webp;base64,${btoa(String.fromCharCode(...bytes))}`;
      if (thumb.length < 30_000) break;
    }
    s.run(addStill, { name: t('stillName', { n: stills.length + 1 }), thumb, ...gradeOf(item) });
  });

  const stills = Object.values(doc.stills ?? {}).sort((a, b) => b.at - a.at);
  const grades = item?.grades;
  const row = 'flex flex-wrap items-center gap-2';
  const head = 'pt-3 pb-1.5 text-sm text-muted';
  return (
    <div className="h-full overflow-y-auto px-3 pb-6">
      <h3 className={head}>{t('versions')}</h3>
      {!item ? <p className="text-sm text-muted">{t('pickClip')}</p> : (
        <div className={row}>
          {(grades?.list ?? []).map((g) => (
            <span key={g.id} className="flex items-center rounded bg-raised">
              <button type="button" aria-pressed={g.id === grades!.active} disabled={locked} onClick={() => g.id !== grades!.active && s.run(switchGrade, { itemId: item.id, gradeId: g.id })} className="h-8 rounded px-2.5 text-sm aria-pressed:text-accent">{g.name}</button>
              {g.id !== grades!.active && !locked && <button type="button" aria-label={t('removeVersion', { name: g.name })} title={t('removeVersion', { name: g.name })} onClick={() => s.run(removeGrade, { itemId: item.id, gradeId: g.id })} className="grid h-8 w-6 place-items-center text-muted hover:text-bad">×</button>}
            </span>
          ))}
          <Button disabled={locked || (grades?.list.length ?? 0) >= MAX_GRADES} onClick={() => {
            const names = new Set(grades?.list.map((g) => g.name) ?? ['A']);
            s.run(addGrade, { itemId: item.id, first: 'A', name: [...'ABCDEFGHIJKLMNOP'].find((c) => !names.has(c)) ?? '+' });
          }}>{t('addVersion')}</Button>
        </div>
      )}

      <h3 className={head}>{t('matching')}</h3>
      <div className={row}>
        <Button disabled={busy} onClick={() => void hold()}>{t('holdFrame')}</Button>
        {reference && <Button variant="primary" disabled={busy || locked} onClick={() => void match()}>{t('match')}</Button>}
      </div>
      {reference && (
        <div className={`${row} pt-2 text-sm`}>
          <img src={reference.url} alt={t('reference')} className="h-14 rounded" />
          <label className="flex items-center gap-2"><input type="checkbox" checked={reference.on} onChange={(e) => s.setReference({ ...reference, on: e.target.checked })} className="size-4 accent-accent" />{t('compare')}</label>
          <Button variant="quiet" onClick={() => s.setReference(null)}>{t('dropReference')}</Button>
        </div>
      )}

      <h3 className={head}>{t('gallery')}</h3>
      {!readOnly && <Button disabled={busy || !item || stills.length >= MAX_STILLS} onClick={() => void save()}>{t('saveStill')}</Button>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.500rem,1fr))] gap-2 pt-2">
        {stills.map((x) => (
          <li key={x.id} className="min-w-0">
            <button type="button" disabled={locked} title={t('applyStill', { name: x.name })} aria-label={t('applyStill', { name: x.name })} onClick={() => s.run(applyGrade, { ids: clips.map((i) => i.id), effects: x.effects, masks: x.masks })} className="block w-full overflow-hidden rounded border border-line hover:border-accent disabled:opacity-60">
              <img src={x.thumb} alt="" className="aspect-video w-full object-cover" />
            </button>
            <div className="flex items-center text-sm">
              <input aria-label={t('stillTitle')} defaultValue={x.name} key={x.name} disabled={readOnly} maxLength={100} onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== x.name) s.run(renameStill, { id: x.id, name }); else e.target.value = x.name; }} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} className="min-w-0 flex-1 truncate rounded bg-transparent px-1 hover:bg-raised" />
              <Menu label={t('stillMenu', { name: x.name })} items={[
                { label: t('asReference'), onSelect: () => s.setReference({ url: x.thumb, name: x.name, split: 0.5, on: true }) },
                ...(readOnly ? [] : [{ label: t('removeStill'), danger: true, onSelect: () => void s.run(removeStill, { id: x.id }) }]),
              ]} />
            </div>
          </li>
        ))}
      </ul>
      {!stills.length && <p className="text-sm text-muted">{t('galleryEmpty')}</p>}

      <h3 className={head}>{t('screen')}</h3>
      <div className="grid gap-1.5 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={view.warn} onChange={(e) => s.setView({ ...view, warn: e.target.checked })} className="size-4 accent-accent" />{t('gamutWarn')}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={view.p3} disabled={!screen && !view.p3} onChange={(e) => s.setView({ ...view, p3: e.target.checked })} className="size-4 accent-accent" />{t('p3')}</label>
        {!screen && <p className="text-muted">{t('p3None')}</p>}
      </div>
    </div>
  );
}
