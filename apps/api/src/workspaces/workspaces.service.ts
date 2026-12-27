import { Injectable } from '@nestjs/common';
import type { Invitation, Member, Role, Workspace } from '@editor/schema';
import { DataSource } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { hashToken, newToken } from '../common/crypto.js';
import { AppError, conflict, forbidden, notFound } from '../common/errors.js';
import { InvitationEntity, UserEntity, WorkspaceEntity, WorkspaceMemberEntity } from '../db/entities.js';
import { MailService } from '../mail/mail.service.js';

const INVITE_MS = 7 * 24 * 3600 * 1000;

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly db: DataSource,
    private readonly mail: MailService,
  ) {}

  async list(userId: string): Promise<Workspace[]> {
    return this.db.query(
      `SELECT w.id, w.name, w.personal, m.role,
              (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id = w.id) AS members
       FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = $1
       ORDER BY w.personal AND w.owner_id = $1 DESC, w.name, w.id`,
      [userId],
    );
  }

  async create(userId: string, name: string): Promise<Workspace> {
    const id = uuid();
    await this.db.transaction(async (m) => {
      await m.insert(WorkspaceEntity, { id, name, ownerId: userId, personal: false });
      await m.insert(WorkspaceMemberEntity, { workspaceId: id, userId, role: 'owner' });
    });
    return { id, name, personal: false, role: 'owner', members: 1 };
  }

  async rename(id: string, name: string): Promise<void> {
    await this.db.getRepository(WorkspaceEntity).update({ id }, { name });
  }

  async remove(workspace: WorkspaceEntity): Promise<void> {
    if (workspace.personal) throw conflict('PERSONAL_WORKSPACE');
    await this.db.getRepository(WorkspaceEntity).delete({ id: workspace.id });
  }

  async members(workspaceId: string): Promise<Member[]> {
    return this.db.query(
      `SELECT u.id AS "userId", u.name, u.email, m.role
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1 ORDER BY m.created_at, u.id`,
      [workspaceId],
    );
  }

  async setRole(workspaceId: string, userId: string, role: Role): Promise<void> {
    await this.changeable(workspaceId, userId);
    await this.db.getRepository(WorkspaceMemberEntity).update({ workspaceId, userId }, { role });
  }

  /** Выйти самому может любой, кроме владельца. Убрать другого может тот, кто управляет. */
  async removeMember(workspaceId: string, userId: string, by: { id: string; manages: boolean }): Promise<void> {
    if (userId !== by.id && !by.manages) throw forbidden();
    await this.changeable(workspaceId, userId);
    await this.db.getRepository(WorkspaceMemberEntity).delete({ workspaceId, userId });
  }

  async invitations(workspaceId: string): Promise<Invitation[]> {
    const rows = await this.db
      .getRepository(InvitationEntity)
      .createQueryBuilder('i')
      .where('i.workspaceId = :workspaceId AND i.expiresAt > now()', { workspaceId })
      .orderBy('i.email')
      .getMany();
    return rows.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString() }));
  }

  async invite(workspace: WorkspaceEntity, by: UserEntity, email: string, role: Role): Promise<Invitation> {
    if (workspace.personal) throw conflict('PERSONAL_WORKSPACE');
    // Иначе регистрация на чужую почту превращается в рассылку от нашего имени.
    if (!by.emailVerifiedAt) throw forbidden('EMAIL_NOT_VERIFIED');
    const existing = await this.db.getRepository(UserEntity).findOneBy({ email });
    if (existing) {
      const member = await this.db
        .getRepository(WorkspaceMemberEntity)
        .existsBy({ workspaceId: workspace.id, userId: existing.id });
      if (member) throw conflict('ALREADY_MEMBER');
    }
    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITE_MS);
    const invitation = { id: uuid(), workspaceId: workspace.id, email, role, tokenHash: hashToken(token), expiresAt };
    // Повторное приглашение заменяет прошлое, старая ссылка перестаёт работать.
    await this.db.getRepository(InvitationEntity).upsert(invitation, ['workspaceId', 'email']);
    const saved = await this.db.getRepository(InvitationEntity).findOneByOrFail({ workspaceId: workspace.id, email });
    this.mail.send('invite', existing?.locale ?? by.locale, email, token, workspace.name);
    return { id: saved.id, email, role, expiresAt: expiresAt.toISOString() };
  }

  async cancelInvitation(workspaceId: string, id: string): Promise<void> {
    const r = await this.db.getRepository(InvitationEntity).delete({ id, workspaceId });
    if (!r.affected) throw notFound();
  }

  async accept(user: UserEntity, token: string): Promise<{ workspaceId: string }> {
    return this.db.transaction(async (m) => {
      const invitation = await m.findOne(InvitationEntity, {
        where: { tokenHash: hashToken(token) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!invitation || invitation.expiresAt < new Date()) throw new AppError(400, 'TOKEN_INVALID');
      if (invitation.email !== user.email) throw forbidden('INVITE_OTHER_EMAIL');
      await m
        .createQueryBuilder()
        .insert()
        .into(WorkspaceMemberEntity)
        .values({ workspaceId: invitation.workspaceId, userId: user.id, role: invitation.role })
        .orIgnore()
        .execute();
      await m.delete(InvitationEntity, { id: invitation.id });
      if (!user.emailVerifiedAt) await m.update(UserEntity, { id: user.id }, { emailVerifiedAt: new Date() });
      return { workspaceId: invitation.workspaceId };
    });
  }

  private async changeable(workspaceId: string, userId: string): Promise<void> {
    const member = await this.db.getRepository(WorkspaceMemberEntity).findOneBy({ workspaceId, userId });
    if (!member) throw notFound();
    if (member.role === 'owner') throw conflict('OWNER_IMMUTABLE');
  }
}
