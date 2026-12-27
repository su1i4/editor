import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Letter } from '../src/mail/mail.service.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://editor:editor@localhost:5433/editor_test';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-test';
process.env.AUTH_LIMIT_PER_MINUTE ??= '1000';
process.env.TRUST_PROXY = '0';
delete process.env.SMTP_URL;
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.S3_ENDPOINT ??= 'http://localhost:9000';
process.env.S3_REGION ??= 'us-east-1';
process.env.S3_BUCKET = 'editor-test';
process.env.S3_ACCESS_KEY_ID = process.env.TEST_S3_ACCESS_KEY_ID ?? 'editor';
process.env.S3_SECRET_ACCESS_KEY = process.env.TEST_S3_SECRET_ACCESS_KEY ?? 'editor-local-secret';

if (!new URL(process.env.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Тесты стирают базу. Имя тестовой базы должно заканчиваться на _test');
}

const { createApp } = await import('../src/bootstrap.js');
const { MailService } = await import('../src/mail/mail.service.js');
const { DataSource } = await import('typeorm');
const { dbOptions } = await import('../src/db/options.js');

export const letters: Letter[] = [];
let app: NestExpressApplication;
let base = '';

export async function start(): Promise<NestExpressApplication> {
  app = await createApp();
  app.get(MailService).deliver = async (l) => void letters.push(l);
  await app.listen(0);
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  return app;
}
export const stop = () => app.close();

export async function boot(): Promise<NestExpressApplication> {
  const db = await new DataSource({ ...dbOptions, logging: false }).initialize();
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await db.runMigrations();
  await db.destroy();
  return start();
}

export type Reply = { status: number; body: any };

/** Маленький браузер: хранит cookie и шлёт Origin. */
export class Client {
  cookies = new Map<string, string>();
  me: { id: string; email: string } = { id: '', email: '' };
  workspaceId = '';

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        origin: 'http://localhost:3000',
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair = ''] = c.split(';');
      const [k = '', v = ''] = pair.split('=');
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
    const text = await res.text();
    return { status: res.status, body: text ? (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) : null };
  }
  /** Файл как есть: так загружают шрифты. */
  async raw(path: string, body: Buffer): Promise<Reply> {
    return this.call('POST', path, body, { 'content-type': 'application/octet-stream' });
  }
  async bytes(path: string): Promise<Buffer> {
    const res = await fetch(`${base}/api/v1${path}`, { headers: { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
    return Buffer.from(await res.arrayBuffer());
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b?: unknown) => this.call('POST', p, b);
  patch = (p: string, b?: unknown) => this.call('PATCH', p, b);
  put = (p: string, b?: unknown) => this.call('PUT', p, b);
  del = (p: string) => this.call('DELETE', p);
}

export const PASSWORD = 'correct horse battery';
let counter = 0;

export async function signUp(verified = false): Promise<Client> {
  const c = new Client();
  const r = await c.post('/auth/register', { email: `u${++counter}@test.kg`, password: PASSWORD, name: `Участник ${counter}` });
  if (r.status !== 201) throw new Error(JSON.stringify(r));
  c.me = r.body;
  c.workspaceId = (await c.get('/workspaces')).body[0].id;
  if (verified) await c.post('/auth/verify', { token: await tokenFor(c.me.email) });
  return c;
}

/** Письма уходят в фоне, поэтому ждём. */
export async function tokenFor(email: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const letter = letters.findLast((l) => l.to === email);
    const token = letter?.text.match(/#(\S+)/)?.[1];
    if (token) {
      letters.splice(letters.indexOf(letter!), 1);
      return token;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Письмо на ${email} не пришло`);
}
