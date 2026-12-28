import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  WEB_ORIGIN: z.url().transform((u) => new URL(u).origin),
  JWT_SECRET: z.string().min(32, 'нужно не меньше 32 символов'),
  SMTP_URL: z.string().optional().transform((v) => v || undefined),
  MAIL_FROM: z.string().default('Editor <no-reply@localhost>'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Сколько весь сервис может потратить на модели за день, доллары. Дальше новые просьбы ждут завтра. */
  AI_DAILY_STOP_USD: z.coerce.number().min(0).default(10),
  /** Кому сообщить, когда потрачено 80%. */
  AI_ALERT_EMAIL: z.string().optional().transform((v) => v || undefined),
  TELEGRAM_BOT_TOKEN: z.string().optional().transform((v) => v || undefined),
  TELEGRAM_CHAT_ID: z.string().optional().transform((v) => v || undefined),
  AUTH_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
});

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Проверьте переменные окружения:\n${lines.join('\n')}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.JWT_SECRET.startsWith('local-development')) {
    throw new Error('JWT_SECRET взят из примера. Создайте свой: openssl rand -base64 48');
  }
  return parsed.data;
}

export const config = load();
export const secureCookies = config.WEB_ORIGIN.startsWith('https://');
