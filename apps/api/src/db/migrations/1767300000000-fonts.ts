import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Fonts1767300000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE fonts (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        name text NOT NULL,
        style text NOT NULL,
        size int NOT NULL,
        cyrillic boolean NOT NULL,
        kyrgyz boolean NOT NULL,
        axes jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX fonts_workspace_idx ON fonts (workspace_id);
      CREATE FUNCTION remember_font() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO storage_garbage (prefix) VALUES ('fonts/' || OLD.workspace_id || '/' || OLD.id || '/');
        RETURN OLD;
      END $$;
      CREATE TRIGGER fonts_garbage BEFORE DELETE ON fonts FOR EACH ROW EXECUTE FUNCTION remember_font();
    `);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE fonts; DROP FUNCTION remember_font()');
  }
}
