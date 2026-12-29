import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/AppError.js';

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 }));
    return;
  }
  if (req.auth.role !== 'admin') {
    next(new AppError({ code: 'FORBIDDEN', statusCode: 403 }));
    return;
  }
  next();
}
