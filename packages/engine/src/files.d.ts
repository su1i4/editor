/** Чего нет в стандартных типах DOM: файлы на диске браузера из воркера. */
interface FileSystemSyncAccessHandle {
  write(data: AllowSharedBufferSource, o?: { at?: number }): number;
  flush(): void;
  close(): void;
}
interface FileSystemFileHandle {
  createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle>;
}
interface FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
}
