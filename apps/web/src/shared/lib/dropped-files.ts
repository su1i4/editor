export type PickedFile = { file: File; handle?: FileSystemFileHandle; /** Папки от корня перетаскивания. */ folders: string[] };

const HIDDEN = /^(\.|Thumbs\.db$|desktop\.ini$)/i;

async function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const out: FileSystemEntry[] = [];
  // Браузер отдаёт папку порциями по сто файлов.
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
    if (!part.length) return out;
    out.push(...part);
  }
}

async function walk(entry: FileSystemEntry, folders: string[], out: PickedFile[]): Promise<void> {
  if (HIDDEN.test(entry.name)) return;
  if (entry.isFile) {
    const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
    out.push({ file, folders });
  } else {
    for (const e of await readAll(entry as FileSystemDirectoryEntry)) await walk(e, [...folders, entry.name], out);
  }
}

/** Вызывать сразу в обработчике drop: после первого ожидания браузер очищает список. */
export async function droppedFiles(data: DataTransfer): Promise<PickedFile[]> {
  const items = [...data.items].filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry());
  const handles = items.map(
    (i) => (i as { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.().catch(() => null) ?? null,
  );
  const plain = [...data.files];
  const out: PickedFile[] = [];
  for (const [i, entry] of entries.entries()) {
    if (!entry) continue;
    const before = out.length;
    await walk(entry, [], out);
    const handle = await handles[i];
    if (entry.isFile && handle?.kind === 'file' && out[before]) out[before].handle = handle as FileSystemFileHandle;
  }
  return out.length || entries.some(Boolean) ? out : plain.map((file) => ({ file, folders: [] }));
}

export const fromInput = (files: FileList): PickedFile[] =>
  [...files]
    .filter((f) => !HIDDEN.test(f.name))
    .map((file) => ({ file, folders: file.webkitRelativePath.split('/').slice(0, -1) }));

/** В Chrome и Edge вместе с файлом получаем право открыть его снова. null: такого окна нет. */
export async function pickWithHandles(): Promise<PickedFile[] | null> {
  const picker = (window as { showOpenFilePicker?(o: object): Promise<FileSystemFileHandle[]> }).showOpenFilePicker;
  if (!picker) return null;
  try {
    const handles = await picker({ multiple: true });
    return await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle, folders: [] })));
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return [];
    return null;
  }
}
