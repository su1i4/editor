import { readFile, writeFile } from 'node:fs/promises';
import decode from 'heic-decode';

// Отдельный процесс: декодер на WASM держит кадр целиком в памяти, и его падение не должно уронить воркер.
const [, , from, to] = process.argv;
const { width, height, data } = await decode({ buffer: await readFile(from!) });
await writeFile(to!, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
process.stdout.write(JSON.stringify({ width, height }));
