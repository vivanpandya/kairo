import { getSafeErrorCopy, type ApiErrorBody } from '@kairo/shared';
import type { NextFunction, Request, Response } from 'express';
import type { AppLogger } from '../config/logger.js';
import { isAppError } from '../utils/AppError.js';

export function toPublicErrorBody(
  error: unknown,
  traceId: string,
): { statusCode: number; body: ApiErrorBody } {
  if (isAppError(error)) {
    const body: ApiErrorBody = {
      code: error.code,
      message: error.message,
      traceId,
    };
    if (error.retryAfterSeconds !== undefined) {
      body.retryAfterSeconds = error.retryAfterSeconds;
    }
    if (error.fields && error.fields.length > 0) {
      body.fields = error.fields;
    }
    return { statusCode: error.statusCode, body };
  }

  const maybeSyntax = error as { type?: string; status?: number };
  if (maybeSyntax?.type === 'entity.too.large' || maybeSyntax?.status === 413) {
    return {
      statusCode: 413,
      body: {
        code: 'PAYLOAD_TOO_LARGE',
        message: getSafeErrorCopy('PAYLOAD_TOO_LARGE'),
        traceId,
      },
    };
  }
  if (maybeSyntax?.type === 'entity.parse.failed' || maybeSyntax?.status === 400) {
    return {
      statusCode: 400,
      body: {
        code: 'BAD_REQUEST',
        message: 'Malformed JSON body.',
        traceId,
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      code: 'INTERNAL_ERROR',
      message: getSafeErrorCopy('INTERNAL_ERROR'),
      traceId,
    },
  };
}

export function createErrorHandler(logger: AppLogger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const traceId = req.traceId || 'unknown';
    const { statusCode, body } = toPublicErrorBody(err, traceId);

    if (statusCode >= 500) {
      logger.error(
        {
          traceId,
          code: body.code,
          statusCode,
          errName: err instanceof Error ? err.name : typeof err,
        },
        'Unhandled request error',
      );
    }

    if (res.headersSent) {
      return;
    }

    if (body.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(body.retryAfterSeconds));
    }

    res.status(statusCode).json({ error: body });
  };
}
