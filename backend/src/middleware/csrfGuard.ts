import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@kairo/shared';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createCsrfGuard(config: AppConfig) {
  const allowedSet = new Set(config.allowedOrigins);

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!UNSAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const origin = req.get('origin');
    if (!origin || !allowedSet.has(origin.replace(/\/+$/, ''))) {
      next(new AppError({ code: 'CSRF_FAILED', statusCode: 403 }));
      return;
    }

    const clientHeader = req.get(CLIENT_HEADER_NAME);
    if (clientHeader !== CLIENT_HEADER_VALUE) {
      next(new AppError({ code: 'CSRF_FAILED', statusCode: 403 }));
      return;
    }

    const contentLength = req.get('content-length');
    const transferEncoding = req.get('transfer-encoding');
    const hasBody =
      (contentLength !== undefined && Number.parseInt(contentLength, 10) > 0) ||
      Boolean(transferEncoding);

    if (hasBody) {
      const contentType = req.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('application/json')) {
        next(new AppError({ code: 'UNSUPPORTED_MEDIA_TYPE', statusCode: 415 }));
        return;
      }
    }

    next();
  };
}
