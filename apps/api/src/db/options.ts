import { DefaultNamingStrategy, type DataSourceOptions } from 'typeorm';
import { config } from '../config.js';
import { entities } from './entities.js';
import { Foundation1766800000000 } from './migrations/1766800000000-foundation.js';
import { Media1766900000000 } from './migrations/1766900000000-media.js';
import { SaveId1767000000000 } from './migrations/1767000000000-save-id.js';
import { Exports1767100000000 } from './migrations/1767100000000-exports.js';
import { Looks1767200000000 } from './migrations/1767200000000-looks.js';
import { Fonts1767300000000 } from './migrations/1767300000000-fonts.js';
import { Speech1767400000000 } from './migrations/1767400000000-speech.js';
import { Ai1767500000000 } from './migrations/1767500000000-ai.js';

class SnakeNaming extends DefaultNamingStrategy {
  override columnName(property: string, custom: string | undefined, prefixes: string[]): string {
    return custom ?? [...prefixes, property].join('_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  }
}

export const dbOptions: DataSourceOptions = {
  type: 'postgres',
  url: config.DATABASE_URL,
  entities,
  // Новую миграцию дописывайте в конец списка.
  migrations: [Foundation1766800000000, Media1766900000000, SaveId1767000000000, Exports1767100000000, Looks1767200000000, Fonts1767300000000, Speech1767400000000, Ai1767500000000],
  namingStrategy: new SnakeNaming(),
  synchronize: false,
  // 'error' сюда не добавлять: вместе с ошибкой он пишет параметры запроса, то есть хеши паролей и токенов.
  logging: ['migration'],
};
