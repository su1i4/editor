import type { Role } from '@editor/schema';
import type { ProjectEntity, UserEntity, WorkspaceEntity } from '../db/entities.js';

export type AuthContext = { user: UserEntity; sessionId: string };

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: AuthContext;
      workspace?: WorkspaceEntity;
      project?: ProjectEntity;
      role?: Role;
    }
  }
}
