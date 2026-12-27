/** Сборщик букв лежит отдельным файлом рядом со страницей. */
import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';

const engine = createRequire(new URL('../../../packages/engine/package.json', import.meta.url));
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await copyFile(engine.resolve('harfbuzzjs/dist/harfbuzz.wasm'), new URL('../dist/harfbuzz.wasm', import.meta.url));
