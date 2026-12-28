import { z } from 'zod';
import { FRAME_RATE_KEYS, PRESET_KEYS, projectDocSchema, type FrameRateKey } from './document.js';

/** Договор между api и web. Обе стороны берут типы и проверки отсюда. */

export const LOCALES = ['ru', 'ky', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const ROLES = ['owner', 'admin', 'editor', 'commenter', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const ASSIGNABLE_ROLES = ['admin', 'editor', 'commenter', 'viewer'] as const;

const RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, admin: 3, owner: 4 };
export type Action = 'read' | 'comment' | 'edit' | 'manage' | 'own';
const NEED: Record<Action, number> = { read: 0, comment: 1, edit: 2, manage: 3, own: 4 };
export const can = (role: Role, action: Action): boolean => RANK[role] >= NEED[action];

export const ERROR_CODES = [
  'VALIDATION', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'BAD_ORIGIN', 'PAYLOAD_TOO_LARGE', 'INTERNAL',
  'INVALID_CREDENTIALS', 'WRONG_PASSWORD', 'EMAIL_TAKEN', 'TOKEN_INVALID',
  'ALREADY_MEMBER', 'INVITE_OTHER_EMAIL', 'EMAIL_NOT_VERIFIED', 'OWNER_IMMUTABLE', 'PERSONAL_WORKSPACE',
  'PROJECT_IN_TRASH', 'VERSION_CONFLICT', 'DOCUMENT_INVALID',
  'QUOTA_EXCEEDED', 'FILE_TOO_LARGE', 'UPLOAD_INCOMPLETE', 'ASSET_IN_USE', 'ASSET_NOT_READY', 'STORAGE_UNAVAILABLE', 'EXPORT_LIMIT', 'DOCUMENT_STALE', 'LUT_INVALID', 'FONT_INVALID', 'FONT_UNAVAILABLE', 'TOO_MANY', 'AI_DISABLED', 'CONSENT_REQUIRED', 'AI_OFF', 'CREDITS_EXHAUSTED', 'AI_LIMIT', 'RUN_BUSY', 'PRICE_CHANGED',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const apiErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  details: z.unknown().optional(),
  requestId: z.string(),
});

// Нулевой символ PostgreSQL в тексте не хранит.
const line = (max: number) => z.string().trim().min(1).max(max).refine((s) => !s.includes('\0'));
const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
/** Верхняя граница нужна, чтобы хеширование нельзя было нагрузить мегабайтной строкой. */
const password = z.string().min(10).max(200);
const token = z.string().min(20).max(200);
const date = z.iso.datetime();

export const registerSchema = z.object({ email, password, name: line(100), locale: z.enum(LOCALES).default('ru') });
export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({ token, password });
export const tokenSchema = z.object({ token });
export const updateMeSchema = z.object({ name: line(100).optional(), locale: z.enum(LOCALES).optional() });
export const changePasswordSchema = z.object({ current: z.string().min(1).max(200), next: password });

export const meSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  locale: z.enum(LOCALES),
  emailVerified: z.boolean(),
});
export type Me = z.infer<typeof meSchema>;

export const sessionInfoSchema = z.object({
  id: z.string(),
  device: z.string(),
  ip: z.string(),
  lastUsedAt: date,
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

export const workspaceNameSchema = z.object({ name: line(100) });
export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  personal: z.boolean(),
  role: z.enum(ROLES),
  members: z.int(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
});
export type Member = z.infer<typeof memberSchema>;

export const inviteSchema = z.object({ email, role: z.enum(ASSIGNABLE_ROLES) });
export const memberRoleSchema = z.object({ role: z.enum(ASSIGNABLE_ROLES) });
export const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  expiresAt: date,
});
export type Invitation = z.infer<typeof invitationSchema>;

export const createProjectSchema = z.object({
  name: line(200),
  preset: z.enum(PRESET_KEYS).default('youtube1080'),
  frameRate: z.enum(FRAME_RATE_KEYS as [FrameRateKey, ...FrameRateKey[]]).default('30'),
});
export type CreateProject = z.infer<typeof createProjectSchema>;
export const updateProjectSchema = z.object({ name: line(200) });
export const PROJECT_STATES = ['active', 'archived', 'trash'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
export const listProjectsSchema = z.object({
  state: z.enum(PROJECT_STATES).default('active'),
  search: z.string().trim().max(200).refine((s) => !s.includes('\0')).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const projectSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  state: z.enum(PROJECT_STATES),
  role: z.enum(ROLES),
  summary: z.object({
    width: z.number(),
    height: z.number(),
    fps: z.number(),
    seconds: z.number(),
    sequences: z.number(),
  }),
  createdAt: date,
  updatedAt: date,
  /** Когда проект удалится из корзины насовсем. */
  purgeAt: date.nullable(),
});
export type Project = z.infer<typeof projectSchema>;
export const projectPageSchema = z.object({ items: z.array(projectSchema), nextCursor: z.string().nullable() });

/** saveId: метка последней записи. По ней вкладка узнаёт, дошло ли её сохранение, если ответ потерялся. */
export const documentSchema = z.object({ version: z.int(), saveId: z.string().nullable(), document: projectDocSchema });
export const saveDocumentSchema = z.object({ baseVersion: z.int().positive(), saveId: z.uuid().optional(), document: z.unknown() });
export const savedDocumentSchema = z.object({ version: z.int() });
