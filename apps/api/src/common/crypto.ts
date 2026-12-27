import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const newToken = () => randomBytes(32).toString('base64url');
/** Токен длинный и случайный, поэтому хватает быстрого хеша. Пароли хешируются через argon2. */
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
export const sameHash = (a: string, b: string | null) =>
  b !== null && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
