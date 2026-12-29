import { getSafeErrorCopy, type ErrorCode, type FieldError } from '@kairo/shared';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly retryAfterSeconds?: number;
  public readonly fields?: FieldError[];
  public readonly internalCode?: string;

  constructor(options: {
    code: ErrorCode;
    statusCode: number;
    message?: string;
    retryAfterSeconds?: number;
    fields?: FieldError[];
    internalCode?: string;
    cause?: unknown;
  }) {
    super(
      options.message ?? getSafeErrorCopy(options.code, options.retryAfterSeconds),
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'AppError';
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.fields = options.fields;
    this.internalCode = options.internalCode;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
