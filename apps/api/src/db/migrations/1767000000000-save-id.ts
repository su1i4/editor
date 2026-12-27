import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SaveId1767000000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE doc_snapshots ADD COLUMN save_id uuid');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE doc_snapshots DROP COLUMN save_id');
  }
}
