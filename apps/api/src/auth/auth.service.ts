import { Injectable } from '@nestjs/common';
import type { Locale, Me, SessionInfo } from '@editor/schema';
import { hash, verify } from '@node-rs/argon2';
import type { CookieOptions, Request, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { DataSource, type EntityManager } from 'typeorm';
import { v7 as uuid } from 'uuid';
import { hashToken, newToken, sameHash } from '../common/crypto.js';
import { AppError, conflict, isUniqueViolation, notFound, unauthorized } from '../common/errors.js';
import { uuidParam } from '../common/input.js';
import type { AuthContext } from '../common/request.js';
import { config, secureCookies } from '../config.js';
import { EmailTokenEntity, SessionEntity, UserEntity, WorkspaceEntity, WorkspaceMemberEntity } from '../db/entities.js';
import { MailService } from '../mail/mail.service.js';

const ACCESS_SECONDS = 10 * 60;
const REFRESH_MS = 30 * 24 * 3600 * 1000;
/** Ответ с новым токеном мог потеряться в сети. Прошлый токен ещё 30 секунд не считаем кражей. */
const REUSE_GRACE_MS = 30_000;
const VERIFY_MS = 24 * 3600 * 1000;
const RESET_MS = 3600 * 1000;

const ACCESS_COOKIE = 'access';
const REFRESH_COOKIE = 'refresh';
const REFRESH_PATH = '/api/v1/auth';
const key = new TextEncoder().encode(config.JWT_SECRET);

const PERSONAL_NAME: Record<Locale, string> = { ru: 'Личное', ky: 'Жеке', en: 'Personal' };

export const toMe = (u: UserEntity): Me => ({
  id: u.id,
  email: u.email,
  name: u.name,
  locale: u.locale,
  emailVerified: u.emailVerifiedAt !== null,
});

@Injectable()
export class AuthService {
  /** Проверяем и для несуществующей почты, иначе её выдаёт время ответа. */
  private readonly dummyHash = hash(newToken());

  constructor(
    private readonly db: DataSource,
    private readonly mail: MailService,
  ) {}

  async register(input: { email: string; password: string; name: string; locale: Locale }): Promise<UserEntity> {
    const passwordHash = await hash(input.password);
    const user = this.db.getRepository(UserEntity).create({
      id: uuid(), email: input.email, name: input.name, locale: input.locale, passwordHash, emailVerifiedAt: null,
    });
    const workspaceId = uuid();
    try {
      await this.db.transaction(async (m) => {
        await m.insert(UserEntity, user);
        await m.insert(WorkspaceEntity, {
          id: workspaceId, name: PERSONAL_NAME[input.locale], ownerId: user.id, personal: true,
        });
        await m.insert(WorkspaceMemberEntity, { workspaceId, userId: user.id, role: 'owner' });
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('EMAIL_TAKEN');
      throw e;
    }
    await this.sendToken(user, 'verify');
    return user;
  }

  async login(email: string, password: string): Promise<UserEntity> {
    const user = await this.withPassword({ email });
    const ok = await verify(user?.passwordHash ?? (await this.dummyHash), password);
    if (!user || !ok) throw unauthorized('INVALID_CREDENTIALS');
    return user;
  }

  // ---------- сессии ----------

  async openSession(req: Request, res: Response, userId: string): Promise<void> {
    const id = uuid();
    const secret = newToken();
    await this.db.getRepository(SessionEntity).insert({
      id, userId,
      refreshHash: hashToken(secret),
      previousHash: null,
      rotatedAt: new Date(),
      device: (req.get('user-agent') ?? '').slice(0, 300),
      ip: req.ip ?? '',
      expiresAt: new Date(Date.now() + REFRESH_MS),
      revokedAt: null,
    });
    await this.setCookies(res, userId, id, secret);
  }

  async refresh(req: Request, res: Response): Promise<void> {
    const [id, secret] = this.readRefresh(req);
    const next = newToken();
    const userId = await this.db.transaction(async (m) => {
      const session = await m.findOne(SessionEntity, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!session || session.revokedAt || session.expiresAt < new Date()) return null;
      const given = hashToken(secret);
      const current = sameHash(given, session.refreshHash);
      const recent =
        sameHash(given, session.previousHash) && Date.now() - session.rotatedAt.getTime() < REUSE_GRACE_MS;
      if (!current && !recent) {
        // Старый токен показали второй раз: у кого-то копия. Закрываем всю цепочку.
        await m.update(SessionEntity, { id }, { revokedAt: new Date() });
        return null;
      }
      await m.update(SessionEntity, { id }, {
        refreshHash: hashToken(next),
        previousHash: session.refreshHash,
        rotatedAt: new Date(),
        expiresAt: new Date(Date.now() + REFRESH_MS),
        ip: req.ip ?? '',
      });
      return session.userId;
    });
    if (!userId) {
      this.clearCookies(res);
      throw unauthorized();
    }
    await this.setCookies(res, userId, id, next);
  }

  /** Подпись отсекает мусор без базы, база даёт мгновенный отзыв. */
  async authenticate(req: Request): Promise<AuthContext | null> {
    const token: unknown = req.cookies?.[ACCESS_COOKIE];
    if (typeof token !== 'string') return null;
    let sessionId: string;
    try {
      const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
      sessionId = uuidParam(payload.sid);
    } catch {
      return null;
    }
    const session = await this.db.getRepository(SessionEntity).findOneBy({ id: sessionId });
    if (!session || session.revokedAt || session.expiresAt < new Date()) return null;
    const user = await this.db.getRepository(UserEntity).findOneBy({ id: session.userId });
    return user && { user, sessionId };
  }

  async logout(req: Request, res: Response): Promise<void> {
    const raw: unknown = req.cookies?.[REFRESH_COOKIE];
    this.clearCookies(res);
    if (typeof raw !== 'string') return;
    const [id, secret] = this.readRefresh(req);
    await this.db.getRepository(SessionEntity).update({ id, refreshHash: hashToken(secret) }, { revokedAt: new Date() });
  }

  async listSessions({ user, sessionId }: AuthContext): Promise<SessionInfo[]> {
    const rows = await this.db
      .getRepository(SessionEntity)
      .createQueryBuilder('s')
      .where('s.userId = :id AND s.revokedAt IS NULL AND s.expiresAt > now()', { id: user.id })
      .orderBy('s.rotatedAt', 'DESC')
      .getMany();
    return rows.map((s) => ({
      id: s.id, device: s.device, ip: s.ip, lastUsedAt: s.rotatedAt.toISOString(), current: s.id === sessionId,
    }));
  }

  async revokeSession(userId: string, id: string): Promise<void> {
    const r = await this.db.getRepository(SessionEntity).update({ id, userId }, { revokedAt: new Date() });
    if (!r.affected) throw notFound();
  }

  // ---------- почта и пароль ----------

  async resendVerification(user: UserEntity): Promise<void> {
    if (!user.emailVerifiedAt) await this.sendToken(user, 'verify');
  }

  async verifyEmail(token: string): Promise<void> {
    await this.db.transaction(async (m) => {
      const userId = await this.consume(m, token, 'verify');
      await m.update(UserEntity, { id: userId }, { emailVerifiedAt: new Date() });
    });
  }

  /** Ответ одинаковый, есть такая почта или нет. Работу не ждём, чтобы не выдать это временем. */
  forgot(email: string): void {
    void this.db
      .getRepository(UserEntity)
      .findOneBy({ email })
      .then((user) => user && this.sendToken(user, 'reset'))
      .catch(() => {});
  }

  async reset(token: string, password: string): Promise<void> {
    const passwordHash = await hash(password);
    await this.db.transaction(async (m) => {
      const userId = await this.consume(m, token, 'reset');
      // Ссылка пришла на почту, значит она заодно подтверждена.
      await m.query('UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId, passwordHash]);
      await this.revokeAll(m, userId);
    });
  }

  async changePassword({ user, sessionId }: AuthContext, current: string, next: string): Promise<void> {
    const full = await this.withPassword({ id: user.id });
    if (!full || !(await verify(full.passwordHash, current))) throw new AppError(400, 'WRONG_PASSWORD');
    const passwordHash = await hash(next);
    await this.db.transaction(async (m) => {
      await m.update(UserEntity, { id: user.id }, { passwordHash });
      await this.revokeAll(m, user.id, sessionId);
    });
  }

  // ---------- внутреннее ----------

  private withPassword(where: { email: string } | { id: string }): Promise<UserEntity | null> {
    return this.db
      .getRepository(UserEntity)
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where(where)
      .getOne();
  }

  private async revokeAll(m: EntityManager, userId: string, except?: string): Promise<void> {
    await m.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND id IS DISTINCT FROM $2::uuid', [userId, except ?? null]);
  }

  private async sendToken(user: UserEntity, kind: 'verify' | 'reset'): Promise<void> {
    const token = newToken();
    await this.db.transaction(async (m) => {
      await m.delete(EmailTokenEntity, { userId: user.id, kind });
      await m.insert(EmailTokenEntity, {
        id: uuid(), userId: user.id, kind,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + (kind === 'verify' ? VERIFY_MS : RESET_MS)),
        usedAt: null,
      });
    });
    this.mail.send(kind, user.locale, user.email, token);
  }

  /** Одним запросом: два одновременных перехода по ссылке не сработают оба. */
  private async consume(m: EntityManager, token: string, kind: 'verify' | 'reset'): Promise<string> {
    const r = await m
      .createQueryBuilder()
      .update(EmailTokenEntity)
      .set({ usedAt: () => 'now()' })
      .where('token_hash = :hash AND kind = :kind AND used_at IS NULL AND expires_at > now()', { hash: hashToken(token), kind })
      .returning('user_id')
      .execute();
    const row = (r.raw as { user_id: string }[])[0];
    if (!row) throw new AppError(400, 'TOKEN_INVALID');
    return row.user_id;
  }

  private readRefresh(req: Request): [string, string] {
    const raw: unknown = req.cookies?.[REFRESH_COOKIE];
    const [id, secret] = typeof raw === 'string' ? raw.split('.') : [];
    if (!id || !secret) throw unauthorized();
    try {
      return [uuidParam(id), secret];
    } catch {
      throw unauthorized();
    }
  }

  private async setCookies(res: Response, userId: string, sessionId: string, secret: string): Promise<void> {
    const access = await new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_SECONDS}s`)
      .sign(key);
    res.cookie(ACCESS_COOKIE, access, { ...this.cookie('/api'), maxAge: ACCESS_SECONDS * 1000 });
    res.cookie(REFRESH_COOKIE, `${sessionId}.${secret}`, { ...this.cookie(REFRESH_PATH), maxAge: REFRESH_MS });
  }

  private clearCookies(res: Response): void {
    res.clearCookie(ACCESS_COOKIE, this.cookie('/api'));
    res.clearCookie(REFRESH_COOKIE, this.cookie(REFRESH_PATH));
  }

  private cookie(path: string): CookieOptions {
    return { httpOnly: true, secure: secureCookies, sameSite: 'lax', path };
  }
}
