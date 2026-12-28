import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Ai1767500000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      -- Поиск по смыслу. Без расширения сервер не поднимется: в Docker берём образ pgvector/pgvector:pg16.
      CREATE EXTENSION IF NOT EXISTS vector;

      ALTER TABLE asset_derivatives DROP CONSTRAINT asset_derivatives_kind_check;
      ALTER TABLE asset_derivatives ADD CONSTRAINT asset_derivatives_kind_check CHECK (kind IN ('proxy', 'poster', 'sprite', 'waveform', 'mezzanine', 'keyframes', 'sound'));
      CREATE UNIQUE INDEX jobs_shots_open_idx ON jobs (ref_id, type) WHERE type IN ('shots', 'describe') AND status IN ('queued', 'running');

      -- Разбор файла: фразы, планы, звук. Служит всем проектам пространства и уходит вместе с файлом.
      CREATE TABLE media_segments (
        id uuid PRIMARY KEY,
        asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('phrase', 'shot', 'sound')),
        number integer NOT NULL,
        start_tick bigint NOT NULL,
        end_tick bigint NOT NULL,
        text text NOT NULL DEFAULT '',
        quality real,
        meta jsonb NOT NULL DEFAULT '{}',
        vector vector(384),
        version integer NOT NULL,
        words tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
        UNIQUE (asset_id, kind, number)
      );
      CREATE INDEX media_segments_words_idx ON media_segments USING gin (words);
      CREATE INDEX media_segments_blank_idx ON media_segments (id) WHERE vector IS NULL AND text <> '';
      -- Какие шаги разбора у файла готовы. source: по какой расшифровке собраны фразы.
      CREATE TABLE media_analysis (
        asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
        step text NOT NULL CHECK (step IN ('phrases', 'shots', 'described')),
        version integer NOT NULL,
        source uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (asset_id, step)
      );

      -- Настройки пространства: user_id и project_id пустые. Режим человека в проекте: заполнены оба.
      CREATE TABLE ai_settings (
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        user_id uuid REFERENCES users ON DELETE CASCADE,
        project_id uuid REFERENCES projects ON DELETE CASCADE,
        mode text CHECK (mode IN ('off', 'assist', 'auto')),
        quality text CHECK (quality IN ('fast', 'careful')),
        hidden boolean NOT NULL DEFAULT false,
        monthly_cap integer CHECK (monthly_cap >= 0),
        updated_by uuid REFERENCES users ON DELETE SET NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((user_id IS NULL) = (project_id IS NULL)),
        UNIQUE NULLS NOT DISTINCT (workspace_id, user_id, project_id)
      );

      -- Кредиты и другие расходы. Остаток это сумма, строки не переписываем: только резерв становится списанием.
      CREATE TABLE usage_ledger (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        metric text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('grant', 'reserve', 'charge', 'refund')),
        amount integer NOT NULL,
        ref text NOT NULL,
        user_id uuid REFERENCES users ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      -- Одна задача списывается один раз и возвращается один раз, сколько бы раз воркер её ни повторял.
      CREATE UNIQUE INDEX usage_ledger_once_idx ON usage_ledger (metric, ref, (CASE kind WHEN 'reserve' THEN 'charge' ELSE kind END));
      CREATE INDEX usage_ledger_list_idx ON usage_ledger (workspace_id, metric, created_at);

      CREATE TABLE ai_threads (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        created_by uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        title text NOT NULL,
        summary text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ai_threads_list_idx ON ai_threads (project_id, created_by, created_at DESC);
      CREATE TABLE ai_runs (
        id uuid PRIMARY KEY,
        thread_id uuid NOT NULL REFERENCES ai_threads ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        created_by uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        mode text NOT NULL CHECK (mode IN ('assist', 'auto')),
        quality text NOT NULL CHECK (quality IN ('fast', 'careful')),
        recipe text NOT NULL,
        brief jsonb NOT NULL,
        status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'ready', 'accepted', 'failed', 'canceled')),
        wait_reason text CHECK (wait_reason IN ('question', 'price', 'job', 'provider')),
        question jsonb,
        doing text,
        -- Состояние агента после последнего шага: с него задача продолжается после падения.
        state jsonb,
        document json,
        base_version integer NOT NULL,
        result jsonb,
        versions jsonb NOT NULL DEFAULT '{}',
        steps integer NOT NULL DEFAULT 0,
        attempts integer NOT NULL DEFAULT 0,
        credits_price integer NOT NULL,
        cost numeric(12, 6) NOT NULL DEFAULT 0,
        error_code text,
        wake_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      );
      CREATE INDEX ai_runs_list_idx ON ai_runs (thread_id, created_at);
      CREATE INDEX ai_runs_open_idx ON ai_runs (updated_at) WHERE status IN ('queued', 'running', 'waiting');
      CREATE INDEX ai_runs_cost_idx ON ai_runs (created_at);
      CREATE TABLE ai_messages (
        id uuid PRIMARY KEY,
        thread_id uuid NOT NULL REFERENCES ai_threads ON DELETE CASCADE,
        run_id uuid REFERENCES ai_runs ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('user', 'assistant')),
        content text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ai_messages_list_idx ON ai_messages (thread_id, created_at);
      CREATE TABLE ai_steps (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES ai_runs ON DELETE CASCADE,
        number integer NOT NULL,
        kind text NOT NULL,
        input jsonb,
        output jsonb,
        model text,
        tokens jsonb,
        cost numeric(12, 6) NOT NULL DEFAULT 0,
        started_at timestamptz NOT NULL,
        finished_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (run_id, number)
      );
      -- Привязано к исходнику, а не к клипу: клип можно разрезать, ответ на «почему» останется верным.
      CREATE TABLE ai_decisions (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES ai_runs ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        asset_id uuid NOT NULL REFERENCES assets ON DELETE CASCADE,
        from_tick bigint NOT NULL,
        to_tick bigint NOT NULL,
        action text NOT NULL CHECK (action IN ('use', 'drop')),
        reason text NOT NULL,
        alternatives jsonb NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ai_decisions_list_idx ON ai_decisions (project_id, asset_id);
      CREATE TABLE ai_memory (
        id uuid PRIMARY KEY,
        scope text NOT NULL CHECK (scope IN ('user', 'project', 'workspace')),
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        project_id uuid REFERENCES projects ON DELETE CASCADE,
        text text NOT NULL,
        created_by uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((scope = 'project') = (project_id IS NOT NULL))
      );
      CREATE INDEX ai_memory_list_idx ON ai_memory (workspace_id);
      -- Кадры таймлайна для помощника: рисует worker-render отдельной очередью.
      CREATE TABLE ai_frames (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES ai_runs ON DELETE CASCADE,
        sequence_id text NOT NULL,
        document json,
        ticks jsonb NOT NULL,
        keys jsonb,
        status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE FUNCTION tell_run() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.steps = OLD.steps AND NEW.doing IS NOT DISTINCT FROM OLD.doing THEN RETURN NEW; END IF;
        PERFORM pg_notify('editor_events', json_build_object('type', CASE NEW.status WHEN 'waiting' THEN 'run.question' WHEN 'ready' THEN 'run.ready' WHEN 'failed' THEN 'run.failed' ELSE 'run.step' END,
          'id', NEW.id, 'workspaceId', NEW.workspace_id, 'projectId', NEW.project_id, 'threadId', NEW.thread_id, 'userId', NEW.created_by, 'status', NEW.status, 'doing', NEW.doing, 'steps', NEW.steps)::text);
        RETURN NEW;
      END $$;
      CREATE TRIGGER ai_runs_tell AFTER INSERT OR UPDATE ON ai_runs FOR EACH ROW EXECUTE FUNCTION tell_run();
    `);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE ai_frames, ai_memory, ai_decisions, ai_steps, ai_messages, ai_runs, ai_threads, usage_ledger, ai_settings, media_analysis, media_segments;
      DROP FUNCTION tell_run();
      DELETE FROM jobs WHERE type IN ('shots', 'describe');
      DROP INDEX jobs_shots_open_idx;
      DELETE FROM ai_consents WHERE scope = 'material';
      DELETE FROM asset_derivatives WHERE kind IN ('keyframes', 'sound');
      ALTER TABLE asset_derivatives DROP CONSTRAINT asset_derivatives_kind_check;
      ALTER TABLE asset_derivatives ADD CONSTRAINT asset_derivatives_kind_check CHECK (kind IN ('proxy', 'poster', 'sprite', 'waveform', 'mezzanine'));
    `);
  }
}
