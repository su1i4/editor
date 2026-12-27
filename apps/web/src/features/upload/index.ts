'use client';

import type { Asset, MediaRef } from '@editor/schema';
import { addMedia, createBin, describeMedia, relinkMedia } from '@editor/timeline';
import type { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { assetKeys } from '@/entities/asset';
import type { DocumentStore } from '@/entities/document';
import { projectKeys } from '@/entities/project';
import { api } from '@/shared/api/client';
import type { PickedFile } from '@/shared/lib/dropped-files';
import { forgetHandle, saveHandle } from '@/shared/lib/file-handles';
import { inspectLocal, type LocalInfo } from './local-media';
import { uploadFile, type UploadProgress } from './uploader';

/** Файл на пути в проект. Живёт в памяти вкладки, ключ: id записи в медиатеке. */
export type LocalItem = {
  refId: string;
  name: string;
  file: File;
  binId: string | null;
  assetId: string | null;
  info: LocalInfo;
  progress: UploadProgress | null;
  error: unknown;
  /** Служебный файл: в медиатеке не показываем. */
  hidden?: boolean;
};

type State = { items: Record<string, LocalItem> };
export const useUploads = create<State>(() => ({ items: {} }));

const controllers = new Map<string, AbortController>();
const patch = (refId: string, p: Partial<LocalItem>) =>
  useUploads.setState((s) => (s.items[refId] ? { items: { ...s.items, [refId]: { ...s.items[refId], ...p } } } : s));

export const isUploading = () => controllers.size > 0;

export type Context = { projectId: string; workspaceId: string; store: DocumentStore; queries: QueryClient };

/** Папки с диска становятся папками медиатеки. Папка с тем же именем на том же месте не дублируется. */
function binFor(ctx: Context, parent: string | null, folders: string[], made: Map<string, string>): string | null {
  let at = parent;
  for (const name of folders.map((f) => f.trim().slice(0, 200)).filter(Boolean)) {
    const key = `${at ?? ''}/${name}`;
    let next = made.get(key) ?? Object.values(ctx.store.document.bins).find((b) => (b.parentId ?? null) === at && b.name === name)?.id;
    if (!next) {
      next = crypto.randomUUID();
      void ctx.store.run(createBin, { id: next, name, parentId: at });
    }
    made.set(key, next);
    at = next;
  }
  return at;
}

export function addFiles(ctx: Context, picked: PickedFile[], binId: string | null): void {
  const made = new Map<string, string>();
  for (const p of picked) {
    // Пустой файл серверу отправлять незачем, но сказать о нём надо.
    const refId = crypto.randomUUID();
    start(ctx, refId, p, binFor(ctx, binId, p.folders, made), 'add');
  }
}

/** Дубль с микрофона: ложится в медиатеку как обычный файл. Обещание: запись о нём уже в проекте. */
export function addTake(ctx: Context, file: File, take: NonNullable<MediaRef['take']>, folder: string): Promise<string> {
  const refId = crypto.randomUUID();
  return new Promise((resolve, reject) => start(ctx, refId, { file, folders: [] }, binFor(ctx, null, [folder], new Map()), 'add', { take, onLinked: () => resolve(refId), onFailed: reject }));
}

/** Силуэт человека (MK-10): файл нужен проекту, но в медиатеке его не видно. */
export function addSilhouette(ctx: Context, file: File, of: string): Promise<string> {
  const refId = crypto.randomUUID();
  return new Promise((resolve, reject) => start(ctx, refId, { file, folders: [] }, null, 'add', { matteOf: of, onLinked: () => resolve(refId), onFailed: reject }));
}

/** Продолжить прерванную выгрузку или подставить другой файл на место прежнего. */
export function replaceFile(ctx: Context, refId: string, picked: PickedFile): void {
  start(ctx, refId, picked, ctx.store.document.mediaRefs[refId]?.binId ?? null, 'replace');
}

function start(ctx: Context, refId: string, picked: PickedFile, binId: string | null, mode: 'add' | 'replace', extra: { take?: MediaRef['take']; matteOf?: string; onLinked?: () => void; onFailed?: (e: unknown) => void } = {}): void {
  controllers.get(refId)?.abort();
  const { file } = picked;
  const name = file.name.replace(/\0/g, '').slice(0, 500) || 'file';
  const previous = mode === 'replace' ? ctx.store.document.mediaRefs[refId]?.assetId : undefined;
  const controller = new AbortController();
  controllers.set(refId, controller);
  useUploads.setState((s) => ({
    items: { ...s.items, [refId]: { refId, name, file, binId, assetId: null, info: {}, progress: null, error: null, ...(extra.matteOf ? { hidden: true } : {}) } },
  }));
  void work();

  async function work() {
    let linked: Promise<void> | undefined;
    try {
      const info = await inspectLocal(file);
      controller.signal.throwIfAborted();
      patch(refId, { info });
      const asset = await uploadFile({
        workspaceId: ctx.workspaceId,
        file,
        signal: controller.signal,
        onProgress: (progress) => patch(refId, { progress: { ...progress } }),
        onAsset: (assetId, existing) => {
          patch(refId, { assetId });
          if (picked.handle && !existing) void saveHandle(assetId, picked.handle);
          const facts = {
            kind: info.kind ?? existing?.kind ?? undefined,
            duration: info.duration ?? existing?.meta?.duration,
            hasAudio: existing?.meta ? !!existing.meta.audio : info.hasAudio,
          };
          linked =
            mode === 'add'
              ? ctx.store.run(addMedia, { id: refId, assetId, name, interpretation: {}, ...(extra.take ? { take: extra.take } : {}), ...(extra.matteOf ? { matteOf: extra.matteOf } : {}), ...(binId ? { binId } : {}), ...strip(facts) }, { history: false })
              : ctx.store.run(relinkMedia, { id: refId, assetId, name, ...strip(facts) });
          extra.onLinked?.();
        },
      });
      await linked;
      if (previous && previous !== asset.id) await discardAsset(ctx, previous);
      await forgetHandle(asset.id);
      await ctx.queries.invalidateQueries({ queryKey: assetKeys.project(ctx.projectId) });
      patch(refId, { progress: null });
    } catch (error) {
      if (!controller.signal.aborted) patch(refId, { error, progress: null });
      extra.onFailed?.(error);
    } finally {
      if (controllers.get(refId) === controller) controllers.delete(refId);
      void ctx.queries.invalidateQueries({ queryKey: assetKeys.usage(ctx.workspaceId) });
      void ctx.queries.invalidateQueries({ queryKey: projectKeys.document(ctx.projectId), refetchType: 'none' });
    }
  }
}

/** Файл больше не нужен этому проекту. Если он есть в другом, сервер откажет, и это правильно. */
export async function discardAsset(ctx: Context, assetId: string): Promise<void> {
  if (Object.values(ctx.store.document.mediaRefs).some((r) => r.assetId === assetId)) return;
  void forgetHandle(assetId);
  await api(`/workspaces/${ctx.workspaceId}/uploads/${assetId}`, { method: 'DELETE' })
    .catch(() => api(`/workspaces/${ctx.workspaceId}/assets/${assetId}`, { method: 'DELETE' }))
    .catch(() => {});
  void ctx.queries.invalidateQueries({ queryKey: assetKeys.usage(ctx.workspaceId) });
}

const strip = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;

export function dropLocal(refId: string): void {
  controllers.get(refId)?.abort(new DOMException('Отменено', 'AbortError'));
  controllers.delete(refId);
  const { items } = useUploads.getState();
  const item = items[refId];
  if (!item) return;
  if (item.info.poster) URL.revokeObjectURL(item.info.poster);
  const { [refId]: _gone, ...rest } = items;
  useUploads.setState({ items: rest });
}

/** Сервер узнал о файле больше, чем браузер: записываем вид и точную длину в проект. */
export function syncFacts(ctx: Context, assets: Asset[]): void {
  const { mediaRefs } = ctx.store.document;
  const byId = new Map(assets.filter((a) => a.status === 'ready').map((a) => [a.id, a]));
  for (const ref of Object.values(mediaRefs)) {
    const a = byId.get(ref.assetId);
    if (!a?.kind) continue;
    const duration = a.meta?.duration;
    const hasAudio = !!a.meta?.audio;
    const same = ref.hasAudio === hasAudio && (duration === undefined ? ref.duration === undefined : Math.abs((ref.duration ?? 0) - duration) < 2400);
    if (ref.kind === a.kind && same) continue;
    void ctx.store.run(describeMedia, { id: ref.id, kind: a.kind, hasAudio, ...(duration ? { duration } : {}) }, { history: false });
  }
}
