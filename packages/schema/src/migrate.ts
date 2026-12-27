import { projectDocSchema, SCHEMA_VERSION, type ProjectDoc } from './document.js';

type Raw = Record<string, unknown>;

/**
 * Ключ: версия, С которой переводим. Пример на будущее:
 * 1: (doc) => ({ ...doc, newField: [], schemaVersion: 2 })
 */
export const migrations: Record<number, (doc: Raw) => Raw> = {};

/** Документ новее этого кода. Открывать можно только для чтения после обновления страницы. */
export class DocumentTooNewError extends Error {
  constructor(readonly version: number) {
    super(`Документ версии ${version}, код понимает до ${SCHEMA_VERSION}`);
  }
}

export function loadDocument(
  raw: unknown,
  steps: Record<number, (doc: Raw) => Raw> = migrations,
  target: number = SCHEMA_VERSION,
): ProjectDoc {
  let doc = (typeof raw === 'object' && raw !== null ? raw : {}) as Raw;
  const start = doc.schemaVersion;
  if (typeof start !== 'number') throw new Error('У документа нет schemaVersion');
  if (start > target) throw new DocumentTooNewError(start);
  for (let v = start; v < target; v++) {
    const step = steps[v];
    if (!step) throw new Error(`Нет миграции с версии ${v}`);
    doc = step(doc);
    if (doc.schemaVersion !== v + 1) throw new Error(`Миграция ${v} не подняла версию`);
  }
  return projectDocSchema.parse(doc);
}
