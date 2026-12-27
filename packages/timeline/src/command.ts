import type { ProjectDoc } from '@editor/schema';
import type { z } from 'zod';
import { describeOf } from './describe.js';

/** Почему команду нельзя выполнить. Интерфейс показывает текст по коду. */
export const REASONS = ['NOT_FOUND', 'IN_USE', 'CYCLE', 'LOCKED', 'NOTHING', 'BLOCKED', 'SHORT_SOURCE', 'LAST_ONE', 'READ_ONLY'] as const;
export type Reason = (typeof REASONS)[number];

export type Context = {
  /** Новые id зависят только от seed, поэтому повтор команды даёт те же id. */
  newId(): string;
};

export type Command<A extends z.ZodType = z.ZodType> = {
  id: string;
  /** Что делает команда, одной фразой. Лежит в describe.ts вместе с аргументами. */
  describe: string;
  args: A;
  /** Чистая функция: возвращает новый документ, а нетронутые части в нём те же самые объекты. */
  run(doc: ProjectDoc, args: z.output<A>, ctx: Context): ProjectDoc;
};

export const defineCommand = <A extends z.ZodType>(c: Omit<Command<A>, 'describe'>): Command<A> => ({ ...c, describe: describeOf(c.id) });

export class CommandError extends Error {
  constructor(readonly reason: Reason, readonly itemId?: string) {
    super(reason);
  }
}
export const refuse = (reason: Reason, itemId?: string): never => {
  throw new CommandError(reason, itemId);
};

/** Единственный способ изменить документ. */
export function execute<A extends z.ZodType>(
  doc: ProjectDoc,
  command: Command<A>,
  args: z.input<A>,
  seed: string = globalThis.crypto.randomUUID(),
): ProjectDoc {
  let n = 0;
  return command.run(doc, command.args.parse(args), { newId: () => `${seed}.${n++}` });
}
