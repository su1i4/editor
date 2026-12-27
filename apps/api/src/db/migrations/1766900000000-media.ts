import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Media1766900000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      -- Free из раздела 25: 5 ГБ места, файл до 2 ГБ. Тарифы начнут менять эти числа на этапе 10.
      ALTER TABLE workspaces
        ADD COLUMN storage_limit bigint NOT NULL DEFAULT 5368709120,
        ADD COLUMN file_limit bigint NOT NULL DEFAULT 2147483648;

      CREATE TABLE assets (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        name text NOT NULL,
        size bigint NOT NULL CHECK (size > 0),
        fingerprint text NOT NULL,
        sha256 text,
        kind text CHECK (kind IN ('video', 'audio', 'image')),
        status text NOT NULL CHECK (status IN ('uploading', 'queued', 'processing', 'ready', 'failed')),
        error_code text,
        meta jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz
      );
      CREATE INDEX assets_fingerprint_idx ON assets (workspace_id, fingerprint);
      CREATE INDEX assets_deleted_idx ON assets (deleted_at) WHERE deleted_at IS NOT NULL;

      CREATE TABLE uploads (
        asset_id uuid PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
        provider_upload_id text NOT NULL,
        part_size integer NOT NULL,
        expires_at timestamptz NOT NULL
      );

      CREATE TABLE asset_derivatives (
        asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('proxy', 'poster', 'sprite', 'waveform', 'mezzanine')),
        storage_key text NOT NULL,
        size bigint NOT NULL,
        meta jsonb,
        PRIMARY KEY (asset_id, kind)
      );

      CREATE TABLE project_assets (
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
        PRIMARY KEY (project_id, asset_id)
      );
      CREATE INDEX project_assets_asset_idx ON project_assets (asset_id);

      CREATE TABLE jobs (
        id uuid PRIMARY KEY,
        type text NOT NULL,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        ref_id uuid NOT NULL,
        status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
        progress real NOT NULL DEFAULT 0,
        attempts integer NOT NULL DEFAULT 0,
        error_code text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      );
      CREATE INDEX jobs_ref_idx ON jobs (ref_id, created_at DESC);
      CREATE INDEX jobs_open_idx ON jobs (updated_at) WHERE status IN ('queued', 'running');

      -- Строка могла удалиться каскадом, вместе с пространством. Файлы в хранилище об этом не узнают,
      -- поэтому база сама записывает, что осталось убрать.
      CREATE TABLE storage_garbage (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        prefix text NOT NULL,
        provider_upload_id text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE FUNCTION remember_garbage() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO storage_garbage (prefix, provider_upload_id)
        VALUES (
          'assets/' || OLD.workspace_id || '/' || OLD.id || '/',
          (SELECT provider_upload_id FROM uploads WHERE asset_id = OLD.id)
        );
        RETURN OLD;
      END $$;
      CREATE TRIGGER assets_garbage BEFORE DELETE ON assets FOR EACH ROW EXECUTE FUNCTION remember_garbage();
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE jobs, project_assets, asset_derivatives, uploads, assets, storage_garbage;
      DROP FUNCTION remember_garbage;
      ALTER TABLE workspaces DROP COLUMN storage_limit, DROP COLUMN file_limit;
    `);
  }
}
