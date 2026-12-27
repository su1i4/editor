import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const isolation = [
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
];
const security = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  transpilePackages: ['@editor/engine'],
  poweredByHeader: false,
  turbopack: { resolveAlias: { module: { browser: './src/shared/lib/empty-module.mjs' } } },
  async headers() {
    return [
      { source: '/:path*', headers: security },
      // SharedArrayBuffer нужен только там, где работает движок.
      { source: '/projects/:id', headers: isolation },
      { source: '/lab', headers: isolation },
      // Файлы сборки, в том числе воркеры, загружаются и с изолированных страниц.
      { source: '/_next/:path*', headers: [isolation[1]!] },
      // Модели и onnxruntime: он запускает свои потоки сам.
      { source: '/vision/:path*', headers: [isolation[1]!, { key: 'Cache-Control', value: 'public, max-age=604800' }] },
    ];
  },
  /** Сайт и api на одном адресе: cookie остаются своими, CORS не нужен. */
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://localhost:4000'}/api/:path*` }];
  },
};

export default createNextIntlPlugin('./src/shared/i18n/request.ts')(config);
