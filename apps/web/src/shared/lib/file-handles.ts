/**
 * Доступ к файлам на диске между запусками браузера. Работает в Chrome и Edge.
 * В остальных браузерах файл надо выбрать заново, и выгрузка всё равно продолжится с места обрыва.
 */
type Handle = FileSystemFileHandle & {
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
};

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('editor-files', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('handles');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const r = run(db.transaction('handles', mode).objectStore('handles'));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined; // приватный режим или запрет хранилища: обойдёмся выбором файла
  }
}

export const saveHandle = (assetId: string, handle: FileSystemFileHandle) => store('readwrite', (s) => s.put(handle, assetId));
export const forgetHandle = (assetId: string) => store('readwrite', (s) => s.delete(assetId));

/** ask можно включать только в ответ на нажатие, иначе браузер откажет. */
export async function fileFromHandle(assetId: string, ask: boolean): Promise<File | null> {
  const h = (await store('readonly', (s) => s.get(assetId))) as Handle | undefined;
  if (!h) return null;
  try {
    let state = (await h.queryPermission?.({ mode: 'read' })) ?? 'denied';
    if (state === 'prompt' && ask) state = (await h.requestPermission?.({ mode: 'read' })) ?? 'denied';
    return state === 'granted' ? await h.getFile() : null;
  } catch {
    return null; // файл переместили или удалили
  }
}
