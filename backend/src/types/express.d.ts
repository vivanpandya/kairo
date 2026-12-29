import type { PreferencesDto, UserRole } from '@kairo/shared';

export interface AuthenticatedPrincipal {
  userId: string;
  sessionId: string;
  sessionHandle: string;
  sessionExpiresAt: Date;
  idleExpiresAt: Date;
  lastActiveAt: Date;
  recentAuthAt: Date;
  mfaVerifiedAt: Date | null;
  mfaEnabled: boolean;
  mfaRecoveryRequired: boolean;
  restrictedRecovery: boolean;
  emailVerified: boolean;
  credentialVersion: number;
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
