/** Кладёт модели и onnxruntime туда, откуда их отдаёт сайт. Запускается перед dev и build. */
import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const web = path.join(import.meta.dirname, '..');
const to = path.join(web, 'public/vision');
const engine = createRequire(path.join(web, '../../packages/engine/package.json'));
const ort = path.dirname(engine.resolve('onnxruntime-web'));
mkdirSync(to, { recursive: true });
const put = (from) => {
  const file = path.join(to, path.basename(from));
  try { if (statSync(file).size === statSync(from).size) return; } catch { /* ещё нет */ }
  copyFileSync(from, file);
};
// Без суффикса: обычный процессор. asyncify: видеокарта.
for (const f of ['ort-wasm-simd-threaded', 'ort-wasm-simd-threaded.asyncify']) for (const e of ['mjs', 'wasm']) put(path.join(ort, `${f}.${e}`));
for (const f of readdirSync(path.join(web, 'models')).filter((x) => x.endsWith('.onnx'))) put(path.join(web, 'models', f));
