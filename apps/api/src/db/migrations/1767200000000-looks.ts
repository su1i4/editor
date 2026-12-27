import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Looks1767200000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE luts (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        name text NOT NULL,
        cube text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX luts_workspace_idx ON luts (workspace_id);

      CREATE TABLE effect_presets (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        name text NOT NULL,
        shared boolean NOT NULL,
        effects jsonb NOT NULL,
        masks jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX effect_presets_idx ON effect_presets (workspace_id);
    `);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE effect_presets, luts');
  }
}
