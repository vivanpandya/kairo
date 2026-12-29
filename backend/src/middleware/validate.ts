import type { FieldError } from '@kairo/shared';
import type { NextFunction, Request, Response } from 'express';
import type { ZodError, ZodType, ZodTypeDef } from 'zod';
import { AppError } from '../utils/AppError.js';

export function formatZodErrors(error: ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));
}

export function validateBody<T>(schema: ZodType<T, ZodTypeDef, unknown>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      next(
        new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 422,
          fields: formatZodErrors(parsed.error),
        }),
      );
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function parseWithSchema<T>(schema: ZodType<T, ZodTypeDef, unknown>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 422,
      fields: formatZodErrors(parsed.error),
    });
  }
  return parsed.data;
}
