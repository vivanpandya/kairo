import { describe, expect, it, vi } from 'vitest';
import { getSafeErrorCopy } from '@kairo/shared';
import { z } from 'zod';
import { toPublicErrorBody } from '../../../backend/src/middleware/errorHandler.js';
import { formatZodErrors, parseWithSchema } from '../../../backend/src/middleware/validate.js';
import { requireAdmin } from '../../../backend/src/middleware/requireAdmin.js';
import { AppError } from '../../../backend/src/utils/AppError.js';
import type { Request, Response } from 'express';

describe('errorHandler, validate, and requireAdmin', () => {
  it('maps AppError, 413, 400 malformed JSON, and unknown 500 errors safely', () => {
    const appErr = new AppError({
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryAfterSeconds: 12,
      fields: [{ field: 'text', message: 'Too fast' }],
    });
    expect(toPublicErrorBody(appErr, 't1')).toEqual({
      statusCode: 429,
      body: {
        code: 'RATE_LIMITED',
        message: getSafeErrorCopy('RATE_LIMITED', 12),
        traceId: 't1',
        retryAfterSeconds: 12,
        fields: [{ field: 'text', message: 'Too fast' }],
      },
    });

    expect(toPublicErrorBody({ type: 'entity.too.large' }, 't2')).toMatchObject({
      statusCode: 413,
      body: { code: 'PAYLOAD_TOO_LARGE', traceId: 't2' },
    });
    expect(toPublicErrorBody({ type: 'entity.parse.failed' }, 't3')).toMatchObject({
      statusCode: 400,
      body: { code: 'BAD_REQUEST', traceId: 't3' },
    });
    expect(toPublicErrorBody(new Error('secret stack trace'), 't4')).toMatchObject({
      statusCode: 500,
      body: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong. Please try again.',
        traceId: 't4',
      },
    });
  });

  it('formats Zod validation failures and checks admin role guard', () => {
    const schema = z.object({ count: z.number().min(1) });
    const parsed = schema.safeParse({ count: 0 });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(formatZodErrors(parsed.error)[0]?.field).toBe('count');
    }
    expect(() => parseWithSchema(schema, { count: 0 })).toThrow(AppError);
    expect(parseWithSchema(schema, { count: 3 })).toEqual({ count: 3 });

    const next = vi.fn();
    requireAdmin({} as Request, {} as Response, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ code: 'UNAUTHENTICATED', statusCode: 401 });

    next.mockClear();
    requireAdmin({ auth: { role: 'user' } } as Request, {} as Response, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    next.mockClear();
    requireAdmin({ auth: { role: 'admin' } } as Request, {} as Response, next);
    expect(next).toHaveBeenCalledWith();
  });
});
