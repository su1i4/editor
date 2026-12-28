import type { Command } from './command.js';
import * as edit from './edit.js';
import * as grade from './grade.js';
import * as insert from './insert.js';
import * as library from './library.js';
import * as mix from './mix.js';
import * as properties from './properties.js';
import * as reframe from './reframe.js';
import * as sound from './sound.js';
import * as structure from './structure.js';
import * as time from './time.js';
import * as titles from './titles.js';
import * as transitions from './transitions.js';

export * from './command.js';
export { describeArg, fieldsOf, schemaOf } from './describe.js';
export * from './caption-words.js';
export * from './history.js';
export * from './items.js';
export * from './query.js';
export { endOf, isFrozen, speedOf, usedOf } from './sequence-edit.js';
export * from './library.js';
export * from './edit.js';
export * from './structure.js';
export * from './insert.js';
export * from './mix.js';
export * from './properties.js';
export * from './keys.js';
export * from './transitions.js';
export * from './time.js';
export * from './titles.js';
export * from './sound.js';
export * from './reframe.js';
export * from './grade.js';

/** Все команды по имени: так их можно сохранить на диск и повторить после сбоя. */
const isCommand = (x: unknown): x is Command => typeof x === 'object' && x !== null && 'run' in x;
export const COMMANDS: ReadonlyMap<string, Command> = new Map(
  [library, edit, grade, structure, insert, mix, properties, reframe, sound, time, titles, transitions].flatMap((m) => Object.values(m) as unknown[]).filter(isCommand).map((c) => [c.id, c]),
);
export * from './fit.js';
