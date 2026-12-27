import type { Asset, MediaRef, ProjectDoc } from '@editor/schema';
import type { LocalItem } from '@/features/upload';

export type Entry = {
  id: string;
  name: string;
  binId: string | null;
  ref: MediaRef | null;
  asset: Asset | null;
  local: LocalItem | null;
};

export type Status =
  | { kind: 'local'; state: 'waiting' | 'hashing' | 'sending' | 'offline' | 'finishing'; percent: number }
  | { kind: 'server'; state: 'queued' | 'processing'; percent: number }
  | { kind: 'interrupted' | 'missing' | 'ready' }
  | { kind: 'failed'; retry: boolean };

/** Записи проекта вместе с файлами, которые ещё только едут на сервер. */
export function buildEntries(doc: ProjectDoc, assets: Asset[], items: Record<string, LocalItem>): Entry[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const entries: Entry[] = Object.values(doc.mediaRefs).filter((ref) => !ref.matteOf).map((ref) => ({
    id: ref.id, name: ref.name, binId: ref.binId ?? null, ref,
    asset: byId.get(ref.assetId) ?? null,
    local: items[ref.id] ?? null,
  }));
  for (const local of Object.values(items)) {
    if (doc.mediaRefs[local.refId] || local.hidden) continue;
    entries.push({ id: local.refId, name: local.name, binId: local.binId, ref: null, asset: null, local });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id.localeCompare(b.id));
}

export function statusOf(e: Entry, assetsLoaded: boolean): Status {
  if (e.local?.error) return { kind: 'failed', retry: true };
  const p = e.local?.progress;
  if (p) return { kind: 'local', state: p.state, percent: Math.floor((p.sent / p.total) * 100) };
  if (e.asset) {
    const s = e.asset.status;
    if (s === 'uploading') return { kind: 'interrupted' };
    if (s === 'queued' || s === 'processing') return { kind: 'server', state: s, percent: Math.floor((e.asset.progress ?? 0) * 100) };
    if (s === 'failed') return { kind: 'failed', retry: e.asset.error === 'PROCESSING_FAILED' };
    return { kind: 'ready' };
  }
  // Файл только что отправлен, а список с сервера ещё старый.
  if (e.local || !assetsLoaded) return { kind: 'server', state: 'queued', percent: 0 };
  return { kind: 'missing' };
}

export type BinNode = { id: string; name: string; depth: number };

export function flattenBins(doc: ProjectDoc): BinNode[] {
  const children = new Map<string, { id: string; name: string }[]>();
  for (const b of Object.values(doc.bins)) children.set(b.parentId ?? '', [...(children.get(b.parentId ?? '') ?? []), b]);
  const out: BinNode[] = [];
  const walk = (parent: string, depth: number) => {
    for (const b of (children.get(parent) ?? []).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }))) {
      out.push({ id: b.id, name: b.name, depth });
      walk(b.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}
