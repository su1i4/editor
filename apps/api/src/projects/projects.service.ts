import { Injectable } from '@nestjs/common';
import {
  checkInvariants, createProjectDoc, loadDocument, summarize,
  type CreateProject, type listProjectsSchema, type Project, type ProjectDoc, type Role,
} from '@editor/schema';
import { DataSource, type EntityManager } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { z } from 'zod';
import { AppError, conflict } from '../common/errors.js';
import { DocSnapshotEntity, ProjectEntity } from '../db/entities.js';

export const TRASH_DAYS = 30;
/** Именованные версии хранятся всегда, безымянные до этого числа. */
const KEEP_SNAPSHOTS = 50;

const cursorSchema = z.tuple([z.iso.datetime({ precision: 6 }), z.uuid()]);

export const toProject = (p: ProjectEntity, role: Role): Project => ({
  id: p.id,
  workspaceId: p.workspaceId,
  name: p.name,
  state: p.deletedAt ? 'trash' : p.archivedAt ? 'archived' : 'active',
  role,
  summary: p.summary,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
  purgeAt: p.deletedAt && new Date(p.deletedAt.getTime() + TRASH_DAYS * 86_400_000).toISOString(),
});

@Injectable()
export class ProjectsService {
  constructor(private readonly db: DataSource) {}

  async list(workspaceId: string, role: Role, query: z.output<typeof listProjectsSchema>) {
    const q = this.db
      .getRepository(ProjectEntity)
      .createQueryBuilder('p')
      // Дата в JS теряет микросекунды, поэтому точное значение для курсора берём текстом.
      .addSelect(`to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`, 'position')
      .where('p.workspaceId = :workspaceId', { workspaceId })
      .orderBy('p.updated_at', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .limit(query.limit + 1);
    if (query.state === 'trash') q.andWhere('p.deletedAt IS NOT NULL');
    else q.andWhere(`p.deletedAt IS NULL AND p.archivedAt IS ${query.state === 'archived' ? 'NOT NULL' : 'NULL'}`);
    if (query.search) {
      q.andWhere('p.name ILIKE :search', { search: `%${query.search.replace(/[\\%_]/g, '\\$&')}%` });
    }
    if (query.cursor) {
      const [at, id] = decodeCursor(query.cursor);
      q.andWhere('(p.updated_at, p.id) < (:at::timestamptz, :id::uuid)', { at, id });
    }
    const { entities, raw } = await q.getRawAndEntities<{ position: string }>();
    const more = entities.length > query.limit;
    const items = entities.slice(0, query.limit);
    const last = items.at(-1);
    return {
      items: items.map((p) => toProject(p, role)),
      nextCursor:
        more && last
          ? Buffer.from(JSON.stringify([raw[items.length - 1]!.position, last.id])).toString('base64url')
          : null,
    };
  }

  create(workspaceId: string, userId: string, input: CreateProject): Promise<ProjectEntity> {
    const doc = createProjectDoc({ sequenceName: input.name, preset: input.preset, frameRate: input.frameRate });
    return this.db.transaction((m) => this.insert(m, workspaceId, userId, input.name, doc));
  }

  async rename(project: ProjectEntity, name: string): Promise<ProjectEntity> {
    this.assertEditable(project);
    return this.patch(project, { name });
  }

  async duplicate(project: ProjectEntity, userId: string, name: string): Promise<ProjectEntity> {
    this.assertEditable(project);
    const { document } = await this.document(project);
    return this.db.transaction((m) => this.insert(m, project.workspaceId, userId, name, document));
  }

  archive(project: ProjectEntity, on: boolean): Promise<ProjectEntity> {
    this.assertEditable(project);
    return this.patch(project, { archivedAt: on ? new Date() : null });
  }

  trash(project: ProjectEntity): Promise<ProjectEntity> {
    return project.deletedAt ? Promise.resolve(project) : this.patch(project, { deletedAt: new Date() });
  }

  restore(project: ProjectEntity): Promise<ProjectEntity> {
    return this.patch(project, { deletedAt: null });
  }

  /** Версию берём из самого снимка: проект могли сохранить между двумя запросами. */
  async document(project: ProjectEntity): Promise<{ version: number; saveId: string | null; document: ProjectDoc }> {
    const snapshot = await this.db
      .getRepository(DocSnapshotEntity)
      .findOneOrFail({ where: { projectId: project.id }, order: { seq: 'DESC' } });
    return { version: snapshot.seq, saveId: snapshot.saveId, document: loadDocument(snapshot.data) };
  }

  /**
   * Сохраняем, только если никто не сохранил раньше: чужая работа не затирается.
   * На этапе 3 правки пойдут через Yjs, а этот путь останется для импорта и отката.
   */
  async save(project: ProjectEntity, userId: string, baseVersion: number, raw: unknown, saveId?: string): Promise<{ version: number }> {
    this.assertEditable(project);
    const document = parseDocument(raw);
    const version = baseVersion + 1;
    await this.db.transaction(async (m) => {
      const r = await m
        .createQueryBuilder()
        .update(ProjectEntity)
        .set({ docSeq: version, summary: summarize(document) })
        .where('id = :id AND doc_seq = :baseVersion AND deleted_at IS NULL', { id: project.id, baseVersion })
        .execute();
      if (!r.affected) throw conflict('VERSION_CONFLICT');
      await m.insert(DocSnapshotEntity, {
        id: uuid(), projectId: project.id, seq: version, data: document as object, name: null, saveId: saveId ?? null, createdBy: userId,
      });
      await this.linkAssets(m, project.id, project.workspaceId, document);
      await m.query('DELETE FROM doc_snapshots WHERE project_id = $1 AND name IS NULL AND seq <= $2', [project.id, version - KEEP_SNAPSHOTS]);
    });
    return { version };
  }

  async purge(): Promise<number> {
    const r = await this.db
      .createQueryBuilder()
      .delete()
      .from(ProjectEntity)
      .where(`deleted_at < now() - make_interval(days => :days)`, { days: TRASH_DAYS })
      .execute();
    return r.affected ?? 0;
  }

  private async insert(m: EntityManager, workspaceId: string, userId: string, name: string, doc: ProjectDoc) {
    const id = uuid();
    await m.insert(ProjectEntity, {
      id, workspaceId, name, summary: summarize(doc), docSeq: 1, createdBy: userId, archivedAt: null, deletedAt: null,
    });
    await m.insert(DocSnapshotEntity, { id: uuid(), projectId: id, seq: 1, data: doc as object, name: null, createdBy: userId });
    await this.linkAssets(m, id, workspaceId, doc);
    return m.findOneByOrFail(ProjectEntity, { id });
  }

  /**
   * Какие файлы использует проект. По этой таблице решаем, что можно удалить из хранилища.
   * Чужие и несуществующие id просто не попадают в неё. Файл, который вернулся в документ, перестаёт быть удалённым.
   */
  private async linkAssets(m: EntityManager, projectId: string, workspaceId: string, doc: ProjectDoc): Promise<void> {
    const ids = [...new Set(Object.values(doc.mediaRefs).map((r) => r.assetId))].filter((i) => z.uuid().safeParse(i).success);
    await m.query('DELETE FROM project_assets WHERE project_id = $1 AND asset_id <> ALL($2::uuid[])', [projectId, ids]);
    if (!ids.length) return;
    await m.query(
      'UPDATE assets SET deleted_at = NULL WHERE id = ANY($1::uuid[]) AND workspace_id = $2 AND deleted_at IS NOT NULL',
      [ids, workspaceId],
    );
    await m.query(
      `INSERT INTO project_assets (project_id, asset_id)
       SELECT $1, id FROM assets WHERE id = ANY($2::uuid[]) AND workspace_id = $3 ON CONFLICT DO NOTHING`,
      [projectId, ids, workspaceId],
    );
  }

  private async patch(project: ProjectEntity, values: Partial<Pick<ProjectEntity, 'name' | 'archivedAt' | 'deletedAt'>>) {
    const repo = this.db.getRepository(ProjectEntity);
    await repo.update({ id: project.id }, values);
    return repo.findOneByOrFail({ id: project.id });
  }

  private assertEditable(project: ProjectEntity): void {
    if (project.deletedAt) throw conflict('PROJECT_IN_TRASH');
  }
}

function parseDocument(raw: unknown): ProjectDoc {
  let document: ProjectDoc;
  try {
    document = loadDocument(raw);
  } catch (e) {
    throw new AppError(422, 'DOCUMENT_INVALID', {
      problems: e instanceof z.ZodError
        ? e.issues.slice(0, 20).map((i) => ({ code: i.code, path: i.path.join('.') }))
        : [{ code: 'VERSION', path: 'schemaVersion' }],
    });
  }
  const problems = checkInvariants(document);
  if (problems.length) throw new AppError(422, 'DOCUMENT_INVALID', { problems: problems.slice(0, 20) });
  return document;
}

function decodeCursor(cursor: string): [string, string] {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    throw new AppError(400, 'VALIDATION', { fields: ['cursor'] });
  }
}
