'use client';

import { can, type Project } from '@editor/schema';
import { CommandError, createBin, moveBin, moveMedia, removeBin, removeMedia, renameBin, renameMedia } from '@editor/timeline';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { assetKeys, formatSize, useProjectAssets, useUsage } from '@/entities/asset';
import { useDocument } from '@/entities/document';
import { DRAG, useEditor } from '@/features/editor';
import {
  addFiles, discardAsset, dropLocal, isUploading, replaceFile, syncFacts, useUploads, type Context,
} from '@/features/upload';
import { api, ApiError } from '@/shared/api/client';
import { useErrorText } from '@/shared/api/use-error-text';
import { droppedFiles, fromInput, pickWithHandles, type PickedFile } from '@/shared/lib/dropped-files';
import { fileFromHandle } from '@/shared/lib/file-handles';
import { Button, Dialog, FormError, Menu, SelectField, TextField, type MenuItem } from '@/shared/ui';
import { buildEntries, flattenBins, statusOf, type BinNode, type Entry, type Status } from './model';
import { clock, PreviewDialog } from './preview';
import { Thumb } from './thumb';

type View = 'grid' | 'list';
type Ask = { kind: 'bin' } | { kind: 'renameBin'; bin: BinNode } | { kind: 'rename'; entry: Entry } | { kind: 'move'; ids: string[] } | { kind: 'removeBin'; bin: BinNode };

export function MediaLibrary({ project }: { project: Project }) {
  const t = useTranslations('media');
  const locale = useLocale();
  const errorText = useErrorText();
  const queries = useQueryClient();
  const session = useEditor();
  const store = session.doc;
  const doc = useDocument(store);
  const ctx = useMemo<Context>(() => ({ projectId: project.id, workspaceId: project.workspaceId, store, queries }), [project.id, project.workspaceId, store, queries]);
  const editable = can(project.role, 'edit') && project.state !== 'trash';

  const assets = useProjectAssets(project.id);
  const usage = useUsage(project.workspaceId);
  const items = useUploads((s) => s.items);
  const [bin, setBin] = useState<string | null>(null);
  const [view, setView] = useState<View>('grid');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<Ask | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const onPicked = useRef<(files: PickedFile[]) => void>(() => {});
  const lastPicked = useRef<string | null>(null);

  const entries = useMemo(() => buildEntries(doc, assets.data ?? [], items), [doc, assets.data, items]);
  const bins = useMemo(() => flattenBins(doc), [doc]);
  const at = bin && doc.bins[bin] ? bin : null;
  const query = search.trim().toLowerCase();
  const visible = entries.filter((e) => (query ? e.name.toLowerCase().includes(query) : at === null || e.binId === at));
  const chosen = visible.filter((e) => selected.has(e.id));

  useEffect(() => {
    if (editable && assets.data) syncFacts(ctx, assets.data);
  }, [editable, assets.data, ctx]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => isUploading() && e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, []);

  const fail = useCallback((e: unknown) => setError(e instanceof CommandError ? t(`reason.${e.reason}`) : errorText(e)), [errorText, t]);

  const retry = useMutation({
    mutationFn: (assetId: string) => api(`/workspaces/${project.workspaceId}/assets/${assetId}/retry`, { method: 'POST' }),
    onSuccess: () => queries.invalidateQueries({ queryKey: assetKeys.project(project.id) }),
    onError: fail,
  });

  const choose = useCallback(async (use: (files: PickedFile[]) => void) => {
    const files = await pickWithHandles();
    if (files) return files.length ? use(files) : undefined;
    onPicked.current = use;
    picker.current!.click();
  }, []);

  const remove = async (list: Entry[]) => {
    try {
      const refs = list.flatMap((e) => (e.ref ? [e.ref] : []));
      const used = new Set(Object.values(doc.sequences).flatMap((q) => Object.values(q.items).map((i) => i.mediaRefId)));
      if (refs.some((r) => used.has(r.id))) throw new CommandError('IN_USE');
      list.forEach((e) => dropLocal(e.id));
      if (refs.length) await store.run(removeMedia, { ids: refs.map((r) => r.id) });
      const gone = new Set([...refs.map((r) => r.assetId), ...list.flatMap((e) => (e.local?.assetId ? [e.local.assetId] : []))]);
      for (const id of gone) await discardAsset(ctx, id);
      setSelected(new Set());
    } catch (e) {
      fail(e);
    }
  };

  const resume = useCallback(async (e: Entry) => {
    const file = e.asset && (await fileFromHandle(e.asset.id, true));
    if (file) return replaceFile(ctx, e.id, { file, folders: [] });
    await choose((files) => files[0] && replaceFile(ctx, e.id, files[0]));
  }, [choose, ctx]);

  const again = useCallback((e: Entry) => {
    if (e.local?.error) {
      if (e.ref) replaceFile(ctx, e.id, { file: e.local.file, folders: [] });
      else {
        dropLocal(e.id);
        addFiles(ctx, [{ file: e.local.file, folders: [] }], e.binId);
      }
    } else if (e.asset) retry.mutate(e.asset.id);
  }, [ctx, retry]);

  const select = useCallback((id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, order: string[]) => {
    setSelected((old) => {
      if (e.shiftKey && lastPicked.current) {
        const [a, b] = [order.indexOf(lastPicked.current), order.indexOf(id)].sort((x, y) => x - y);
        if (a! >= 0) return new Set(order.slice(a, b! + 1));
      }
      lastPicked.current = id;
      if (!(e.ctrlKey || e.metaKey)) return new Set([id]);
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const openSource = useCallback((id: string) => { if (doc.mediaRefs[id]) session.openSource(id); else setPreviewId(id); }, [doc.mediaRefs, session]);
  const handlers = useRef({ openSource, select, resume, again, remove, setAsk, setPreviewId, choose, ctx, order: [] as string[] });
  handlers.current = { openSource, select, resume, again, remove, setAsk, setPreviewId, choose, ctx, order: visible.map((e) => e.id) };

  const drop = async (e: DragEvent, target: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(false);
    if (!editable) return;
    const own = e.dataTransfer.getData(DRAG);
    if (own) {
      const { ids, bin: moved } = JSON.parse(own) as { ids?: string[]; bin?: string };
      try {
        if (ids) void store.run(moveMedia, { ids, binId: target });
        else if (moved && moved !== target) void store.run(moveBin, { id: moved, parentId: target });
      } catch (x) { fail(x); }
      return;
    }
    const files = await droppedFiles(e.dataTransfer);
    if (files.length) addFiles(ctx, files, target);
  };
  const dragOver = (e: DragEvent) => {
    if (!editable) return;
    e.preventDefault();
    if (e.dataTransfer.types.includes('Files')) setOver(true);
  };

  const preview = entries.find((e) => e.id === previewId) ?? null;
  const loaded = assets.data !== undefined;
  const itemProps = (e: Entry) => ({ entry: e, status: statusOf(e, loaded), selected: selected.has(e.id), editable, handlers });

  return (
    <section
      aria-label={t('title')}
      data-panel="library" tabIndex={-1}
      className={`relative grid h-full min-h-0 content-start gap-3 overflow-y-auto bg-panel p-3 outline-none ${over ? 'shadow-[inset_0_0_0_2px_var(--color-accent)]' : ''}`}
      onPointerDownCapture={() => session.ui.setState({ focus: 'library' })}
      onDragOver={dragOver}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => void drop(e, at)}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input, select, dialog')) return;
        if (e.key === 'Delete' && editable && chosen.length) void remove(chosen);
        if (e.key === 'Escape') setSelected(new Set());
        if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-media] button[aria-pressed]')];
          const now = all.indexOf(document.activeElement as HTMLElement);
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key]!;
          const next = all[Math.max(0, Math.min(all.length - 1, now + step))];
          if (next) { e.preventDefault(); next.focus(); next.click(); }
        }
        if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setSelected(new Set(visible.map((x) => x.id))); }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="sr-only">{t('title')}</h2>
        {editable && (
          <>
            <Button variant="primary" onClick={() => void choose((f) => addFiles(ctx, f, at))}>{t('add')}</Button>
            <Button onClick={() => setAsk({ kind: 'bin' })}>{t('newBin')}</Button>
          </>
        )}
        <span className="ml-auto" />
        <Menu label={t('more')} items={[
          ...(editable ? [{ label: t('addFolder'), onSelect: () => folderInput.current!.click() }] : []),
          { label: t(view === 'grid' ? 'list' : 'grid'), onSelect: () => setView(view === 'grid' ? 'list' : 'grid') },
        ]} />
        <input ref={picker} type="file" multiple hidden onChange={(e) => { const f = fromInput(e.target.files!); e.target.value = ''; onPicked.current(f); }} />
        <input ref={folderInput} type="file" multiple hidden {...{ webkitdirectory: '' }} onChange={(e) => { const f = fromInput(e.target.files!); e.target.value = ''; addFiles(ctx, f, at); }} />
      </div>
      <div className="flex items-center gap-3">
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} className="min-h-9 w-full rounded-md border border-line bg-bg px-3" />
        {usage.data && (
          <p className="shrink-0 text-xs text-muted">{t('usage', { used: formatSize(usage.data.used, locale), limit: formatSize(usage.data.limit, locale) })}</p>
        )}
      </div>
      <FormError>{error ?? (assets.error && errorText(assets.error))}</FormError>
      {editable && chosen.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-raised px-3 py-2">
          <span className="mr-auto">{t('selected', { count: chosen.length })}</span>
          <Button variant="quiet" onClick={() => setAsk({ kind: 'move', ids: chosen.map((e) => e.id) })}>{t('move')}</Button>
          <Button variant="danger" onClick={() => void remove(chosen)}>{t('remove')}</Button>
          <Button variant="quiet" onClick={() => setSelected(new Set())}>{t('clear')}</Button>
        </div>
      )}

      <div className="grid gap-3">
        {bins.length > 0 && (
          <ul className="sticky -top-3 z-1 max-h-36 overflow-y-auto border-b border-line bg-panel py-1 grid content-start gap-0.5">
            <BinRow name={t('root')} depth={0} active={at === null && !query} onOpen={() => setBin(null)} onDrop={(e) => void drop(e, null)} />
            {bins.map((b) => (
              <BinRow
                key={b.id} name={b.name} depth={b.depth + 1} active={at === b.id && !query} id={editable ? b.id : undefined}
                onOpen={() => { setBin(b.id); setSearch(''); }} onDrop={(e) => void drop(e, b.id)}
                menu={editable && (
                  <Menu label={t('actions', { name: b.name })} items={[
                    { label: t('rename'), onSelect: () => setAsk({ kind: 'renameBin', bin: b }) },
                    { label: t('removeBin'), danger: true, onSelect: () => setAsk({ kind: 'removeBin', bin: b }) },
                  ]} />
                )}
              />
            ))}
          </ul>
        )}
        {visible.length === 0 ? (
          <div className="grid content-center justify-items-center gap-2 px-4 py-16 text-center">
            {query ? <p className="text-muted">{t('notFound')}</p>
              : at ? <p className="text-muted">{t('emptyBin')}</p>
                : !editable ? <p className="text-muted">{t('emptyReadonly')}</p>
                  : <><h3 className="text-lg font-semibold">{t('empty')}</h3><p className="max-w-md text-muted">{t('emptyText')}</p></>}
          </div>
        ) : view === 'grid' ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] content-start gap-3">
            {visible.map((e) => <Card key={e.id} {...itemProps(e)} />)}
          </ul>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-sm text-muted">
                <tr>{(['name', 'duration', 'frame', 'size', 'status'] as const).map((c) => <th key={c} className="px-2 py-1.5 font-normal">{t(`columns.${c}`)}</th>)}<th /></tr>
              </thead>
              <tbody>{visible.map((e) => <Row key={e.id} {...itemProps(e)} />)}</tbody>
            </table>
          </div>
        )}
      </div>

      <PreviewDialog entry={preview} workspaceId={project.workspaceId} onClose={() => setPreviewId(null)} />
      <AskDialog ask={ask} bins={bins} onClose={() => setAsk(null)} onError={fail} ctx={ctx} parent={at} />
    </section>
  );
}

function BinRow({ id, name, depth, active, onOpen, onDrop, menu }: { id?: string; name: string; depth: number; active: boolean; onOpen: () => void; onDrop: (e: DragEvent) => void; menu?: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <li
      className={`flex items-center rounded-md ${active ? 'bg-raised' : 'hover:bg-raised/60'} ${over ? 'outline-2 outline-accent' : ''}`}
      draggable={!!id}
      onDragStart={(e) => e.dataTransfer.setData(DRAG, JSON.stringify({ bin: id }))}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); onDrop(e); }}
    >
      <button type="button" aria-current={active || undefined} onClick={onOpen} className="min-h-9 min-w-0 flex-1 truncate py-1.5 pr-2 text-left" style={{ paddingLeft: `${0.6 + depth * 0.8}rem` }}>{name}</button>
      {menu}
    </li>
  );
}

type Handlers = {
  /** Двойной щелчок и Enter: в монитор Source. */
  openSource: (id: string) => void;
  select: (id: string, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, order: string[]) => void;
  resume: (e: Entry) => Promise<void>;
  again: (e: Entry) => void;
  remove: (list: Entry[]) => Promise<void>;
  setAsk: (a: Ask) => void;
  setPreviewId: (id: string) => void;
  choose: (use: (files: PickedFile[]) => void) => Promise<void>;
  ctx: Context;
  order: string[];
};
type ItemProps = { entry: Entry; status: Status; selected: boolean; editable: boolean; handlers: { current: Handlers } };

/** Карточек сотни, а во время выгрузки меняется одна: остальные не перерисовываем. */
const same = (a: ItemProps, b: ItemProps) =>
  a.selected === b.selected && a.editable === b.editable && a.entry.ref === b.entry.ref && a.entry.asset === b.entry.asset &&
  a.entry.local?.info === b.entry.local?.info && a.entry.local?.error === b.entry.local?.error && a.entry.name === b.entry.name &&
  JSON.stringify(a.status) === JSON.stringify(b.status);

const ItemMenu = ({ entry, status, handlers }: ItemProps) => {
  const t = useTranslations('media');
  const h = handlers.current;
  const items: MenuItem[] = [
    ...(entry.ref ? [{ label: t('open'), onSelect: () => h.openSource(entry.id) }] : []),
    { label: t('info'), onSelect: () => h.setPreviewId(entry.id) },
    ...(entry.ref
      ? [
          { label: t('rename'), onSelect: () => h.setAsk({ kind: 'rename', entry }) },
          { label: t('move'), onSelect: () => h.setAsk({ kind: 'move', ids: [entry.id] }) },
          { label: t('replace'), onSelect: () => void h.choose((f) => f[0] && replaceFile(h.ctx, entry.id, f[0])) },
        ]
      : []),
    { label: t(status.kind === 'local' ? 'cancelUpload' : 'remove'), danger: true, onSelect: () => void h.remove([entry]) },
  ];
  return <Menu label={t('actions', { name: entry.name })} items={items} />;
};

function StatusLine({ entry, status, editable, handlers }: ItemProps) {
  const t = useTranslations('media');
  const errorText = useErrorText();
  if (status.kind === 'ready') return null;
  const action = (label: string, run: () => void) =>
    editable && <button type="button" className="relative z-1 justify-self-start underline" onClick={run}>{label}</button>;
  if (status.kind === 'local' || status.kind === 'server') {
    const bar = status.state === 'sending' || status.state === 'processing' || status.state === 'offline';
    return (
      <div className="grid gap-1 text-sm text-muted">
        <p className={status.state === 'offline' ? 'text-accent' : undefined}>{t(status.state, { percent: status.percent })}</p>
        {bar && <div className="h-1 overflow-hidden rounded-full bg-bg"><div className="h-full origin-left bg-accent" style={{ transform: `scaleX(${status.percent / 100})` }} /></div>}
      </div>
    );
  }
  if (status.kind === 'interrupted') {
    return <div className="grid gap-0.5 text-sm" title={t('resumeHint')}><p className="text-accent">{t('interrupted')}</p>{action(t('resume'), () => void handlers.current.resume(entry))}</div>;
  }
  const local = entry.local?.error;
  const text = status.kind === 'missing' ? t('missing')
    : local ? (entry.local!.file.size === 0 ? t('emptyFile') : errorText(local instanceof ApiError ? local : null))
      : t(entry.asset?.error ? `error.${entry.asset.error}` : 'failed');
  const canRetry = status.kind === 'failed' && status.retry && entry.local?.file.size !== 0;
  return (
    <div className="grid gap-0.5 text-sm">
      <p className="text-bad">{text}</p>
      {canRetry ? action(t('retry'), () => handlers.current.again(entry)) : action(t('replace'), () => void handlers.current.choose((f) => f[0] && replaceFile(handlers.current.ctx, entry.id, f[0])))}
    </div>
  );
}

const facts = (e: Entry) => ({
  kind: e.asset?.kind ?? e.ref?.kind ?? e.local?.info.kind ?? null,
  duration: e.asset?.meta?.duration ?? e.ref?.duration ?? e.local?.info.duration,
  frame: e.asset?.meta?.video && `${e.asset.meta.video.width}×${e.asset.meta.video.height}`,
  poster: e.asset?.posterUrl ?? e.local?.info.poster ?? null,
});

const dragItem = (p: ItemProps) => ({
  draggable: p.editable && !!p.entry.ref,
  onDragStart: (e: DragEvent) => {
    const h = p.handlers.current;
    const ids = p.selected ? h.order.filter((id) => document.querySelector(`[data-media="${id}"][data-selected="true"]`)) : [p.entry.id];
    e.dataTransfer.setData(DRAG, JSON.stringify({ ids }));
  },
});

const Card = memo(function Card(p: ItemProps) {
  const { entry, handlers } = p;
  const f = facts(entry);
  return (
    <li
      data-media={entry.id} data-selected={p.selected} {...dragItem(p)}
      className={`relative flex flex-col rounded-lg bg-raised [contain-intrinsic-size:auto_11rem] [content-visibility:auto] ${p.selected ? 'outline-2 -outline-offset-2 outline-accent' : ''}`}
      onDoubleClick={() => handlers.current.openSource(entry.id)}
    >
      <div className="relative z-1" onClick={(e) => handlers.current.select(entry.id, e, handlers.current.order)}>
        <Thumb poster={f.poster} sprite={entry.asset?.sprite ?? null} kind={f.kind} />
      </div>
      <div className="grid flex-1 grid-cols-[minmax(0,1fr)] content-start gap-1 p-2">
        <div className="flex items-start gap-1">
          <button type="button" title={entry.name} aria-pressed={p.selected} className="min-w-0 flex-1 truncate text-left after:absolute after:inset-0" onClick={(e) => handlers.current.select(entry.id, e, handlers.current.order)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handlers.current.openSource(entry.id); } }}>{entry.name}</button>
          {p.editable && <div className="relative z-1 -my-1.5 -mr-1.5"><ItemMenu {...p} /></div>}
        </div>
        {p.status.kind === 'ready' && <p className="text-sm text-muted">{[f.duration && clock(f.duration), f.frame].filter(Boolean).join(', ')}</p>}
        <StatusLine {...p} />
      </div>
    </li>
  );
}, same);

const Row = memo(function Row(p: ItemProps) {
  const t = useTranslations('media');
  const locale = useLocale();
  const { entry, handlers } = p;
  const f = facts(entry);
  return (
    <tr data-media={entry.id} data-selected={p.selected} {...dragItem(p)} className={`border-t border-line ${p.selected ? 'bg-raised' : 'hover:bg-raised/60'}`} onDoubleClick={() => handlers.current.openSource(entry.id)}>
      <td className="max-w-80 px-2 py-1.5"><button type="button" title={entry.name} aria-pressed={p.selected} className="block w-full truncate text-left" onClick={(e) => handlers.current.select(entry.id, e, handlers.current.order)}>{entry.name}</button></td>
      <td className="px-2 whitespace-nowrap tabular-nums text-muted">{f.duration ? clock(f.duration) : ''}</td>
      <td className="px-2 whitespace-nowrap tabular-nums text-muted">{f.frame}</td>
      <td className="px-2 whitespace-nowrap tabular-nums text-muted">{formatSize(entry.asset?.size ?? entry.local?.file.size ?? 0, locale)}</td>
      <td className="min-w-44 px-2 py-1.5">{p.status.kind === 'ready' ? <span className="text-muted">{t('ready')}</span> : <StatusLine {...p} />}</td>
      <td className="w-10">{p.editable && <ItemMenu {...p} />}</td>
    </tr>
  );
}, same);

function AskDialog({ ask, bins, parent, ctx, onClose, onError }: { ask: Ask | null; bins: BinNode[]; parent: string | null; ctx: Context; onClose: () => void; onError: (e: unknown) => void }) {
  const t = useTranslations('media');
  const app = useTranslations('app');
  const { store } = ctx;
  const title = ask && { bin: t('newBin'), renameBin: t('rename'), rename: t('rename'), move: t('moveTo'), removeBin: t('removeBin') }[ask.kind];

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!ask) return;
    const value = String(new FormData(e.currentTarget).get('value') ?? '').trim();
    if (['bin', 'renameBin', 'rename'].includes(ask.kind) && !value) return;
    try {
      if (ask.kind === 'bin') void store.run(createBin, { id: crypto.randomUUID(), name: value, parentId: parent });
      else if (ask.kind === 'renameBin') void store.run(renameBin, { id: ask.bin.id, name: value });
      else if (ask.kind === 'rename') void store.run(renameMedia, { id: ask.entry.id, name: value });
      else if (ask.kind === 'move') void store.run(moveMedia, { ids: ask.ids, binId: value || null });
      else void store.run(removeBin, { id: ask.bin.id });
    } catch (x) { onError(x); }
    onClose();
  };
  return (
    <Dialog open={ask !== null} title={title ?? ''} onClose={onClose}>
      {ask && (
        <form className="grid gap-5" onSubmit={submit}>
          {ask.kind === 'move' ? (
            <SelectField label={t('move')} name="value" autoFocus>
              <option value="">{t('root')}</option>
              {bins.map((b) => <option key={b.id} value={b.id}>{'\u00a0\u00a0'.repeat(b.depth)}{b.name}</option>)}
            </SelectField>
          ) : ask.kind === 'removeBin' ? (
            <p>{t('removeBinText')}</p>
          ) : (
            <TextField label={ask.kind === 'rename' ? t('columns.name') : t('binName')} name="value" autoFocus maxLength={200} required
              defaultValue={ask.kind === 'renameBin' ? ask.bin.name : ask.kind === 'rename' ? ask.entry.name : ''} />
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>{app('cancel')}</Button>
            <Button type="submit" variant={ask.kind === 'removeBin' ? 'danger' : 'primary'}>{ask.kind === 'move' ? t('move') : ask.kind === 'removeBin' ? t('removeBin') : app('save')}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
