import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/AppError.js';

export function createRequireAdmin(requireMfaInProduction = true) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 }));
      return;
    }
    if (req.auth.role !== 'admin') {
      next(new AppError({ code: 'FORBIDDEN', statusCode: 403 }));
      return;
    }
    // Enforce live MFA verification when enrolled or in production mode.
    if (
      (requireMfaInProduction || req.auth.mfaEnabled) &&
      (!req.auth.mfaVerifiedAt || req.auth.restrictedRecovery)
    ) {
      next(new AppError({ code: 'MFA_REQUIRED', statusCode: 403 }));
      return;
    }
    next();
  };
}

export const requireAdmin = createRequireAdmin(false);
