import tseslint from 'typescript-eslint';

const forbid = (files, patterns, message) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group: patterns, message }] }] },
});

/** Слои FSD: каждый видит только те, что ниже. */
const LAYERS = ['views', 'widgets', 'features', 'entities', 'shared'];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', '**/next-env.d.ts', 'apps/web/public/**'] },
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_' }] } },
  { files: ['apps/*/test/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
  { files: ['apps/api/src/common/request.ts'], rules: { '@typescript-eslint/no-namespace': 'off' } },
  // Типы, которых нет в DOM, должны доехать и до сборки сайта.
  { files: ['packages/engine/src/**'], rules: { '@typescript-eslint/triple-slash-reference': 'off' } },
  forbid(['packages/schema/**'], ['react*', 'next*', '@nestjs/*', '@editor/*'], 'schema не зависит ни от кого'),
  forbid(['packages/timeline/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine', '@editor/storage'], 'timeline: чистая логика без GPU, React и сети'),
  forbid(['packages/speech/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine', '@editor/storage'], 'speech: расшифровка без React, движка и сети'),
  forbid(['packages/ai-store/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine', '@editor/timeline'], 'ai-store: только запросы к базе'),
  forbid(['packages/agent/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine', '@editor/storage', '@editor/ai-store', 'bullmq', 'pg', 'ai', '@ai-sdk/*'], 'agent не знает о базе, очередях и поставщиках'),
  forbid(['apps/worker-agent/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine'], 'worker-agent не знает о сайте и движке'),
  forbid(['packages/checks/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine', '@editor/storage'], 'checks: правила без React, движка и сети'),
  forbid(['packages/engine/**'], ['react*', 'next*', '@editor/web', '@editor/api'], 'движок не знает о React и Next.js'),
  forbid(['apps/worker-media/**'], ['react*', 'next*', '@nestjs/*', '@editor/engine'], 'воркер зависит только от договора и хранилища'),
  forbid(['apps/worker-render/**'], ['react*', 'next*', '@nestjs/*'], 'рендер не знает о сайте и api'),
  forbid(['apps/api/**'], ['react*', 'next*', '@editor/engine'], 'api не знает о браузере'),
  ...LAYERS.map((layer, i) =>
    forbid(
      [`apps/web/src/${layer}/**`],
      ['@/app/*', ...LAYERS.slice(0, i + (layer === 'shared' ? 0 : 1)).flatMap((l) => [`@/${l}`, `@/${l}/*`])],
      `Слой ${layer} берёт только из слоёв ниже`,
    ),
  ),
);
