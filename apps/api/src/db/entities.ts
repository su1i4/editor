import type { Locale, ProjectSummary, Role } from '@editor/schema';
import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** Структура таблиц живёт в миграциях, здесь только отображение. Имена колонок в snake_case. */

@Entity('users')
export class UserEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('text') email: string;
  @Column('text', { select: false }) passwordHash: string;
  @Column('text') name: string;
  @Column('text') locale: Locale;
  @Column('timestamptz', { nullable: true }) emailVerifiedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('sessions')
export class SessionEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') userId: string;
  @Column('text') refreshHash: string;
  @Column('text', { nullable: true }) previousHash: string | null;
  @Column('timestamptz') rotatedAt: Date;
  @Column('text') device: string;
  @Column('text') ip: string;
  @Column('timestamptz') expiresAt: Date;
  @Column('timestamptz', { nullable: true }) revokedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('email_tokens')
export class EmailTokenEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') userId: string;
  @Column('text') kind: 'verify' | 'reset';
  @Column('text') tokenHash: string;
  @Column('timestamptz') expiresAt: Date;
  @Column('timestamptz', { nullable: true }) usedAt: Date | null;
}

@Entity('workspaces')
export class WorkspaceEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('text') name: string;
  @Column('uuid') ownerId: string;
  @Column('boolean') personal: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('workspace_members')
export class WorkspaceMemberEntity {
  @PrimaryColumn('uuid') workspaceId: string;
  @PrimaryColumn('uuid') userId: string;
  @Column('text') role: Role;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('invitations')
export class InvitationEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') workspaceId: string;
  @Column('text') email: string;
  @Column('text') role: Role;
  @Column('text') tokenHash: string;
  @Column('timestamptz') expiresAt: Date;
}

@Entity('projects')
export class ProjectEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') workspaceId: string;
  @Column('text') name: string;
  @Column('jsonb') summary: ProjectSummary;
  @Column('integer') docSeq: number;
  @Column('uuid', { nullable: true }) createdBy: string | null;
  @Column('timestamptz', { nullable: true }) archivedAt: Date | null;
  @Column('timestamptz', { nullable: true }) deletedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('doc_snapshots')
export class DocSnapshotEntity {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') projectId: string;
  @Column('integer') seq: number;
  /** json, а не jsonb: документ возвращается байт в байт, порядок ключей не меняется. */
  @Column('json') data: unknown;
  @Column('text', { nullable: true }) name: string | null;
  @Column('uuid', { nullable: true }) saveId: string | null;
  @Column('uuid', { nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

export const entities = [
  UserEntity, SessionEntity, EmailTokenEntity, WorkspaceEntity,
  WorkspaceMemberEntity, InvitationEntity, ProjectEntity, DocSnapshotEntity,
];
