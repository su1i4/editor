/** Собирает замер в одну папку: на машине с видеокартой нужны только Node и Chrome, без pnpm install. */
import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const out = here('../dist/perf');
const engine = createRequire(here('../../../packages/engine/package.json'));
await mkdir(out, { recursive: true });
const common = { bundle: true, format: 'esm', logLevel: 'warning' };
const src = here('../../../packages/engine/src');
await build({ ...common, target: 'chrome130', external: ['module'], outdir: out, entryPoints: { page: here('page.ts'), 'preview.worker': `${src}/preview.worker.ts`, 'export.worker': `${src}/export.worker.ts`, 'job.worker': `${src}/job.worker.ts`, 'vision.worker': `${src}/vision/vision.worker.ts` } });
await build({ ...common, platform: 'node', target: 'node22', outfile: `${out}/run.mjs`, entryPoints: [here('run.ts')], banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
await copyFile(engine.resolve('harfbuzzjs/dist/harfbuzz.wasm'), `${out}/harfbuzz.wasm`);
await copyFile(here('../../../packages/storage/fonts/GolosText.ttf'), `${out}/font.ttf`);
