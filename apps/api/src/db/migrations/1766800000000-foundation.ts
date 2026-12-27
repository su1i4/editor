import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Foundation1766800000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        email text NOT NULL,
        password_hash text NOT NULL,
        name text NOT NULL,
        locale text NOT NULL CHECK (locale IN ('ru', 'ky', 'en')),
        email_verified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX users_email_key ON users (email);

      CREATE TABLE sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        refresh_hash text NOT NULL,
        previous_hash text,
        rotated_at timestamptz NOT NULL,
        device text NOT NULL,
        ip text NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX sessions_user_idx ON sessions (user_id, rotated_at DESC);
      CREATE INDEX sessions_expires_idx ON sessions (expires_at);

      CREATE TABLE email_tokens (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('verify', 'reset')),
        token_hash text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        used_at timestamptz
      );
      CREATE INDEX email_tokens_user_idx ON email_tokens (user_id, kind);

      CREATE TABLE workspaces (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        owner_id uuid NOT NULL REFERENCES users,
        personal boolean NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX workspaces_personal_key ON workspaces (owner_id) WHERE personal;

      CREATE TABLE workspace_members (
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'commenter', 'viewer')),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, user_id)
      );
      CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);
      CREATE UNIQUE INDEX workspace_members_owner_key ON workspace_members (workspace_id) WHERE role = 'owner';

      CREATE TABLE invitations (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        email text NOT NULL,
        role text NOT NULL CHECK (role IN ('admin', 'editor', 'commenter', 'viewer')),
        token_hash text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        UNIQUE (workspace_id, email)
      );

      CREATE TABLE projects (
        id uuid PRIMARY KEY,
        workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
        name text NOT NULL,
        summary jsonb NOT NULL,
        doc_seq integer NOT NULL,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        archived_at timestamptz,
        deleted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX projects_list_idx ON projects (workspace_id, updated_at DESC, id DESC);
      CREATE INDEX projects_trash_idx ON projects (deleted_at) WHERE deleted_at IS NOT NULL;

      CREATE TABLE doc_snapshots (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
        seq integer NOT NULL,
        data json NOT NULL,
        name text,
        created_by uuid REFERENCES users ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (project_id, seq)
      );
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP TABLE doc_snapshots, projects, invitations, workspace_members, workspaces, email_tokens, sessions, users`,
    );
  }
}
