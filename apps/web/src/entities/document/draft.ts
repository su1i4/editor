import type { Change } from '@editor/timeline';

/** Правка, которую можно записать на диск и повторить. */
export type CommandOp = { kind: 'command'; id: string; args: unknown; seed: string };
/** batch: пачка, которая проходит целиком или не проходит вовсе. */
export type Op = CommandOp | { kind: 'batch'; ops: CommandOp[]; label: string } | { kind: 'patch'; changes: Change[] };
/** sent: сколько первых правок ушло на сервер в записи saveId, на которую ещё не было ответа. */
export type Draft = { projectId: string; ops: Op[]; saveId: string | null; sent: number };

const STORE = 'drafts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('editor-drafts', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

let database: Promise<IDBDatabase> | undefined;
async function use<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await (database ??= open());
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode, { durability: 'relaxed' });
      const r = run(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } catch {
    return undefined; // приватный режим: останется только сохранение на сервер
  }
}

/** У каждой вкладки свой черновик. Замок показывает остальным, что она ещё жива. */
export class DraftSlot {
  private readonly key: string;
  private release: () => void = () => {};

  constructor(projectId: string) {
    this.key = `${projectId}/${crypto.randomUUID()}`;
    const closed = new Promise<void>((r) => (this.release = r));
    void navigator.locks?.request(this.key, () => closed);
  }
  write = (d: Draft) => use('readwrite', (s) => s.put(d, this.key));
  clear = () => use('readwrite', (s) => s.delete(this.key));
  close(): void {
    this.release();
  }
}

/** Черновики вкладок этого проекта, которые закрылись или упали, не успев сохраниться. */
export async function abandonedDrafts(projectId: string): Promise<{ draft: Draft; discard: () => Promise<unknown> }[]> {
  const keys = ((await use('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(`${projectId}/`, `${projectId}/\uffff`)))) ?? []) as string[];
  const out: { draft: Draft; discard: () => Promise<unknown> }[] = [];
  for (const key of keys) {
    const dead = navigator.locks ? await navigator.locks.request(key, { ifAvailable: true }, async (lock) => lock !== null) : false;
    if (!dead) continue;
    const draft = (await use('readonly', (s) => s.get(key))) as Draft | undefined;
    if (draft) out.push({ draft, discard: () => use('readwrite', (s) => s.delete(key)) });
  }
  return out;
}
