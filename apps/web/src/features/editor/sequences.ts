import { insertSequence, packSequence, type SequencePack } from '@editor/timeline';
import type { EditorSession } from './session';

/** Буфер секвенций общий для всех вкладок этого браузера. Секвенция бывает на мегабайты, поэтому IndexedDB. */
type Clip = { workspaceId: string; name: string; pack: SequencePack };
function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('editor-clipboard', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('sequence');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const t = open.result.transaction('sequence', mode);
      const r = run(t.objectStore('sequence'));
      t.oncomplete = () => { open.result.close(); resolve(r.result); };
      t.onerror = t.onabort = () => { open.result.close(); reject(t.error); };
    };
  });
}

function insert(s: EditorSession, pack: SequencePack, name: string, after?: string): void {
  const id = crypto.randomUUID();
  try {
    void s.doc.run(insertSequence, { id, name: name.slice(0, 200), ...pack, ...(after ? { after } : {}) });
    s.openSequence(id);
  } catch (e) { s.report(e); }
}
/** PR-11. Копия рядом с исходной. */
export function duplicateSequence(s: EditorSession, name: string): void {
  insert(s, packSequence(s.doc.document, s.state.sequenceId), name, s.state.sequenceId);
}
export async function copySequence(s: EditorSession, workspaceId: string): Promise<void> {
  const clip: Clip = { workspaceId, name: s.sequence.name, pack: packSequence(s.doc.document, s.state.sequenceId) };
  await store('readwrite', (x) => x.put(clip, 'last'));
  s.inform('sequenceCopied');
}
export async function pasteSequence(s: EditorSession, workspaceId: string): Promise<void> {
  const clip = (await store('readonly', (x) => x.get('last') as IDBRequest<Clip | undefined>).catch(() => undefined));
  if (!clip) return s.inform('noSequence');
  if (clip.workspaceId !== workspaceId) return s.inform('otherWorkspace');
  insert(s, clip.pack, clip.name, s.state.sequenceId);
}
