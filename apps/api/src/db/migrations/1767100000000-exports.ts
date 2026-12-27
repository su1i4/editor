import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Exports1767100000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE exports (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        runner text NOT NULL CHECK (runner IN ('browser', 'server')),
        name text NOT NULL,
        status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled')),
        progress real NOT NULL DEFAULT 0,
        attempts integer NOT NULL DEFAULT 0,
        error_code text,
        settings jsonb NOT NULL,
        sequence_id text NOT NULL,
        range_from bigint NOT NULL,
        range_to bigint NOT NULL,
        doc_version integer NOT NULL,
        -- Копия проекта для сервера: пока ролик ждёт очереди, проект могут изменить.
        document json,
        storage_key text,
        size bigint,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      );
      CREATE INDEX exports_project_idx ON exports (project_id, created_at DESC);
      CREATE INDEX exports_open_idx ON exports (updated_at) WHERE status IN ('queued', 'running');

      CREATE FUNCTION remember_export_garbage() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.runner = 'server' THEN
          INSERT INTO storage_garbage (prefix) VALUES ('exports/' || OLD.workspace_id || '/' || OLD.id || '/');
        END IF;
        RETURN OLD;
      END $$;
      CREATE TRIGGER exports_garbage BEFORE DELETE ON exports FOR EACH ROW EXECUTE FUNCTION remember_export_garbage();

      CREATE TABLE export_presets (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        name text NOT NULL,
        shared boolean NOT NULL,
        settings jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX export_presets_idx ON export_presets (workspace_id);
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE export_presets, exports;
      DROP FUNCTION remember_export_garbage;
    `);
  }
}
