import { Injectable, Logger } from '@nestjs/common';
import { catalogFile, FONT_COMMIT, type FontInfo } from '@editor/schema';
import { catalogFont, fontPrefix } from '@editor/storage';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { AppError, conflict, notFound } from '../common/errors.js';
import { StorageService } from '../media/infra.js';
import { BadFont, readFont } from './font-file.js';

const LIMIT = 100;
const COLUMNS = 'id, name, style, size, cyrillic, kyrgyz, axes';

/** Витрина Google Fonts и свои шрифты пространства (TX-05). */
@Injectable()
export class FontsService {
  private readonly log = new Logger(FontsService.name);
  constructor(private readonly db: DataSource, private readonly storage: StorageService) {}

  async catalog(key: string): Promise<Buffer> {
    const file = catalogFile(key);
    if (!file) throw notFound();
    try {
      return await catalogFont(this.storage, file, FONT_COMMIT);
    } catch (e) {
      this.log.warn(String(e));
      throw new AppError(503, 'FONT_UNAVAILABLE');
    }
  }

  list(workspaceId: string): Promise<FontInfo[]> {
    return this.db.query(`SELECT ${COLUMNS} FROM fonts WHERE workspace_id = $1 ORDER BY name, style, id`, [workspaceId]);
  }
  async file(workspaceId: string, id: string): Promise<Buffer> {
    const [row] = await this.db.query('SELECT id FROM fonts WHERE id = $1 AND workspace_id = $2', [id, workspaceId]);
    const bytes = row && (await this.storage.bytes(`${fontPrefix(workspaceId, id)}font`));
    if (!bytes) throw notFound();
    return bytes;
  }
  async add(workspaceId: string, userId: string, body: unknown): Promise<FontInfo> {
    if (!Buffer.isBuffer(body) || !body.length) throw new AppError(422, 'FONT_INVALID', { reason: 'пустой файл' });
    const { bytes, info } = await readFont(body).catch((e: unknown) => {
      if (!(e instanceof BadFont)) this.log.warn(String(e));
      throw new AppError(422, 'FONT_INVALID', { reason: e instanceof Error ? e.message : String(e) });
    });
    const [{ n }] = await this.db.query('SELECT count(*)::int AS n FROM fonts WHERE workspace_id = $1', [workspaceId]);
    if (n >= LIMIT) throw conflict('TOO_MANY', { limit: LIMIT });
    const id = uuid();
    await this.storage.put(`${fontPrefix(workspaceId, id)}font`, bytes, 'font/ttf');
    await this.db.query('INSERT INTO fonts (id, workspace_id, created_by, name, style, size, cyrillic, kyrgyz, axes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      id, workspaceId, userId, info.name, info.style, bytes.length, info.cyrillic, info.kyrgyz, JSON.stringify(info.axes),
    ]);
    return { id, size: bytes.length, ...info };
  }
  async remove(workspaceId: string, id: string): Promise<void> {
    const [rows] = await this.db.query('DELETE FROM fonts WHERE id = $1 AND workspace_id = $2 RETURNING id', [id, workspaceId]);
    if (!rows.length) throw notFound();
  }
}
