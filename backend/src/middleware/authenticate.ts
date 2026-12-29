import type { NextFunction, Request, Response } from 'express';
import { getSessionCookieName, type AuthService } from '../services/authService.js';
import type { AppConfig } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

export function createAuthenticateMiddleware(authService: AuthService, config: AppConfig) {
  const cookieName = getSessionCookieName(config);
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = req.cookies?.[cookieName] as string | undefined;
      if (!token) {
        next(new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 }));
        return;
      }
      // Only deliberate user mutations extend idle expiry — GET polling/auth checks do not.
      const touchActivity = req.method.toUpperCase() !== 'GET' && !req.path.endsWith('/logout');
      req.auth = await authService.verifyToken(token, { touchActivity });
      next();
    } catch (error) {
      next(error);
    }
  };
}
