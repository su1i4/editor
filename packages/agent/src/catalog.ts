import { EFFECTS, SOUND_EFFECTS, TRANSITIONS, type ParamDef } from '@editor/schema';
import { fieldsOf, schemaOf, type Command } from '@editor/timeline';
import { isTime } from './refs.js';
import { OPEN } from './policy.js';

type Json = { type?: string | string[]; properties?: Record<string, Json>; required?: string[]; items?: Json; anyOf?: Json[]; enum?: unknown[]; const?: unknown; description?: string; default?: unknown };

const timed = (s: Json): string => (s.anyOf?.some((x) => x.type === 'null') ? 'время|null' : s.type === 'array' ? 'время[]' : s.type === 'string' ? 'string' : 'время');
/** Схема словами TypeScript: втрое короче JSON Schema, а понимают её модели не хуже. */
function typeOf(s: Json, depth = 0, command = ''): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.length > 14 ? 'строка' : s.enum.map((x) => JSON.stringify(x)).join('|');
  if (s.anyOf) return [...new Set(s.anyOf.map((x) => typeOf(x, depth, command)))].join('|');
  if (s.type === 'array') return `${typeOf(s.items ?? {}, depth, command)}[]`;
  if (s.type === 'object' || s.properties) {
    const p = Object.entries(s.properties ?? {});
    if (!p.length || depth > 2) return 'object';
    return `{${p.map(([k, v]) => `${k}${s.required?.includes(k) ? '' : '?'}: ${isTime(command, k) ? timed(v) : typeOf(v, depth + 1, command)}`).join(', ')}}`;
  }
  return s.type === 'integer' ? 'int' : typeof s.type === 'string' ? s.type : 'any';
}

export function commandText(c: Command): string {
  const s = schemaOf(c) as Json;
  const { sequenceId: _own, ...fields } = s.properties ?? {};
  const notes = fieldsOf(c.id, s as never).filter((f) => f.path !== 'sequenceId' && f.path.split('.').length < 3 && f.field.description).map((f) => `${f.path}: ${f.field.description}`);
  // Модель пишет секунды, о тиках ей знать незачем.
  return `${c.id} ${typeOf({ ...s, properties: fields }, 0, c.id)}\n  ${c.describe}${notes.length ? ` ${notes.join(' ')}` : ''}`.replaceAll('в тиках', 'секундами').replaceAll('тики', 'время');
}
let list = '';
/** Все открытые помощнику команды. Новая команда редактора попадает сюда сама. */
export const commandsText = (): string => (list ||= OPEN.map(commandText).join('\n'));

const param = (k: string, d: ParamDef) => (d.type === 'number' ? `${k} ${d.min}..${d.max} (${d.value})` : d.type === 'choice' ? `${k} ${d.options.join('|')}` : `${k} ${d.type}`);
/** Эффекты и переходы одной строкой каждый. */
export function looksText(what: 'effects' | 'sounds' | 'transitions', group?: string): string {
  const all: Record<string, { group: string; params: Record<string, ParamDef> }> = what === 'effects' ? EFFECTS : what === 'sounds' ? SOUND_EFFECTS : TRANSITIONS;
  return Object.entries(all).filter(([, d]) => !group || d.group === group).map(([k, d]) => `${k} [${d.group}] ${Object.entries(d.params).slice(0, 24).map(([p, x]) => param(p, x)).join(', ')}`).join('\n');
}
