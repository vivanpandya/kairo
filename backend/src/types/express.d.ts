import type { PreferencesDto, UserRole } from '@kairo/shared';

export interface AuthenticatedPrincipal {
  userId: string;
  sessionId: string;
  sessionExpiresAt: Date;
  displayName: string;
  email: string;
  role: UserRole;
  preferences: PreferencesDto;
  createdAt: Date;
}

declare global {
  namespace Express {
    interface Request {
      traceId: string;
      auth?: AuthenticatedPrincipal;
    }
  }
}

export {};
