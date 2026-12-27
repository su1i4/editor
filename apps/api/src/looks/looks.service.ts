import { Injectable } from '@nestjs/common';
import { can, CubeError, effectPresetSchema, parseCube, type createEffectPresetSchema, type createLutSchema, type EffectPreset, type LutInfo, type Role } from '@editor/schema';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import type { z } from 'zod';
import { AppError, conflict, forbidden, notFound } from '../common/errors.js';

const LIMIT = 200;

/** Таблицы цвета и наборы эффектов пространства. */
@Injectable()
export class LooksService {
  constructor(private readonly db: DataSource) {}

  luts(workspaceId: string): Promise<LutInfo[]> {
    return this.db.query('SELECT id, name FROM luts WHERE workspace_id = $1 ORDER BY name, id', [workspaceId]);
  }
  async lut(workspaceId: string, id: string): Promise<{ cube: string }> {
    const [row] = await this.db.query('SELECT cube FROM luts WHERE id = $1 AND workspace_id = $2', [id, workspaceId]);
    if (!row) throw notFound();
    return row;
  }
  async addLut(workspaceId: string, userId: string, body: z.output<typeof createLutSchema>): Promise<LutInfo> {
    try {
      parseCube(body.cube);
    } catch (e) {
      if (e instanceof CubeError) throw new AppError(422, 'LUT_INVALID', { reason: e.message });
      throw e;
    }
    await this.room('luts', workspaceId);
    const id = uuid();
    await this.db.query('INSERT INTO luts (id, workspace_id, created_by, name, cube) VALUES ($1, $2, $3, $4, $5)', [id, workspaceId, userId, body.name, body.cube]);
    return { id, name: body.name };
  }
  async removeLut(workspaceId: string, id: string): Promise<void> {
    const [rows] = await this.db.query('DELETE FROM luts WHERE id = $1 AND workspace_id = $2 RETURNING id', [id, workspaceId]);
    if (!rows.length) throw notFound();
  }

  async presets(workspaceId: string, userId: string): Promise<EffectPreset[]> {
    const rows = await this.db.query(
      'SELECT id, name, shared, created_by, effects, masks FROM effect_presets WHERE workspace_id = $1 AND (shared OR created_by = $2) ORDER BY name, id', [workspaceId, userId],
    );
    return rows.map((r: { created_by: string }) => effectPresetSchema.parse({ ...r, mine: r.created_by === userId }));
  }
  async addPreset(workspaceId: string, userId: string, p: z.output<typeof createEffectPresetSchema>): Promise<EffectPreset> {
    await this.room('effect_presets', workspaceId);
    const id = uuid();
    await this.db.query('INSERT INTO effect_presets (id, workspace_id, created_by, name, shared, effects, masks) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      id, workspaceId, userId, p.name, p.shared, JSON.stringify(p.effects), JSON.stringify(p.masks),
    ]);
    return { id, mine: true, ...p };
  }
  /** Свой удаляет автор, чужой общий только администратор. */
  async removePreset(workspaceId: string, userId: string, role: Role, id: string): Promise<void> {
    const [row] = await this.db.query('SELECT created_by FROM effect_presets WHERE id = $1 AND workspace_id = $2 AND (shared OR created_by = $3)', [id, workspaceId, userId]);
    if (!row) throw notFound();
    if (row.created_by !== userId && !can(role, 'manage')) throw forbidden();
    await this.db.query('DELETE FROM effect_presets WHERE id = $1', [id]);
  }

  private async room(table: 'luts' | 'effect_presets', workspaceId: string): Promise<void> {
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE workspace_id = $1`, [workspaceId]);
    if (n >= LIMIT) throw conflict('TOO_MANY', { limit: LIMIT });
  }
}
