import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Speech1767400000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE jobs DROP CONSTRAINT jobs_status_check;
      ALTER TABLE jobs ADD CONSTRAINT jobs_status_check CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled'));
      -- Кто и откуда попросил. Файл один на всё пространство, поэтому проект здесь только для показа.
      ALTER TABLE jobs ADD COLUMN project_id uuid REFERENCES projects ON DELETE SET NULL,
                       ADD COLUMN created_by uuid REFERENCES users ON DELETE SET NULL,
                       ADD COLUMN input jsonb;
      -- Двойное нажатие не ставит вторую расшифровку того же файла.
      CREATE UNIQUE INDEX jobs_speech_open_idx ON jobs (ref_id) WHERE type = 'speech' AND status IN ('queued', 'running');

      -- Одна на файл: служит всем проектам пространства. Слова лежат в хранилище рядом с файлом и уходят вместе с ним.
      CREATE TABLE transcripts (
        id uuid PRIMARY KEY,
        asset_id uuid NOT NULL UNIQUE REFERENCES assets ON DELETE CASCADE,
        language text NOT NULL,
        model text NOT NULL,
        storage_key text NOT NULL,
        size integer NOT NULL,
        duration bigint NOT NULL,
        words integer NOT NULL,
        speakers integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE ai_consents (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        scope text NOT NULL,
        text_version integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz
      );
      CREATE UNIQUE INDEX ai_consents_open_idx ON ai_consents (workspace_id, user_id, scope) WHERE revoked_at IS NULL;

      -- Сервисы ИИ отмечаются здесь раз в 20 секунд. Молчит минуту, значит не работает.
      CREATE TABLE ai_services (name text PRIMARY KEY, can text[] NOT NULL, seen_at timestamptz NOT NULL DEFAULT now());

      CREATE FUNCTION tell_job() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.progress = OLD.progress THEN RETURN NEW; END IF;
        PERFORM pg_notify('editor_events', json_build_object('type', 'job.progress', 'job', NEW.type, 'id', NEW.id, 'workspaceId', NEW.workspace_id,
          'projectId', NEW.project_id, 'assetId', NEW.ref_id, 'status', NEW.status, 'progress', NEW.progress)::text);
        RETURN NEW;
      END $$;
      CREATE TRIGGER jobs_tell AFTER INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION tell_job();
      CREATE FUNCTION tell_export() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.progress = OLD.progress THEN RETURN NEW; END IF;
        PERFORM pg_notify('editor_events', json_build_object('type', 'job.progress', 'job', 'export', 'id', NEW.id, 'workspaceId', NEW.workspace_id,
          'projectId', NEW.project_id, 'assetId', NULL, 'status', NEW.status, 'progress', NEW.progress)::text);
        RETURN NEW;
      END $$;
      CREATE TRIGGER exports_tell AFTER INSERT OR UPDATE ON exports FOR EACH ROW EXECUTE FUNCTION tell_export();
    `);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TRIGGER jobs_tell ON jobs; DROP TRIGGER exports_tell ON exports; DROP FUNCTION tell_job(); DROP FUNCTION tell_export();
      DROP TABLE ai_services, ai_consents, transcripts;
      DELETE FROM jobs WHERE type = 'speech' OR status = 'canceled';
      DROP INDEX jobs_speech_open_idx;
      ALTER TABLE jobs DROP COLUMN project_id, DROP COLUMN created_by, DROP COLUMN input;
      ALTER TABLE jobs DROP CONSTRAINT jobs_status_check;
      ALTER TABLE jobs ADD CONSTRAINT jobs_status_check CHECK (status IN ('queued', 'running', 'done', 'failed'));
    `);
  }
}
