import { Storage, storageConfigFrom } from '@editor/storage';
import { config } from './config.js';

for (const line of await new Storage(storageConfigFrom(process.env)).setup([config.WEB_ORIGIN])) console.log(line);
