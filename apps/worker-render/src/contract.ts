import type { ProjectDoc, ResolvedExport } from '@editor/schema';

/** О чём договариваются Node и страница, которая рисует кадры. */
export type PageTask = {
  document: ProjectDoc;
  sequenceId: string;
  from: number;
  to: number;
  settings: ResolvedExport;
  /** Какие файлы есть. Сами они лежат по адресу /source/<id>. */
  sources: Record<string, { image: boolean; color?: number[] }>;
  /** Таблицы цвета лежат по адресу /lut/<id>. */
  luts: string[];
  /** Шрифты титров лежат по адресу /font/<ключ>. Пустой ответ 404: своего шрифта больше нет. */
};
export type PageFailure = { code: string; message: string };
export type PageReply = { ok: true } | { ok: false; error: PageFailure; /** Кадр, слои, эффекты и видеокарта в момент сбоя. */ where?: unknown };
export type Chunk = { index: number; first: number; count: number };
