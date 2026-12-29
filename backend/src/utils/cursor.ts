import { Types } from 'mongoose';
import { AppError } from './AppError.js';

export interface CursorToken {
  ts: Date;
  id: Types.ObjectId;
}

export function encodeCursor(ts: Date, id: Types.ObjectId | string): string {
  const payload = JSON.stringify({
    t: ts.toISOString(),
    i: typeof id === 'string' ? id : id.toHexString(),
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): CursorToken {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as { t?: unknown; i?: unknown };
    if (typeof parsed.t !== 'string' || typeof parsed.i !== 'string') {
      throw new Error('Missing fields');
    }
    const ts = new Date(parsed.t);
    if (Number.isNaN(ts.getTime()) || !Types.ObjectId.isValid(parsed.i)) {
      throw new Error('Invalid cursor values');
    }
    return { ts, id: new Types.ObjectId(parsed.i) };
  } catch {
    throw new AppError({
      code: 'BAD_REQUEST',
      statusCode: 400,
      message: 'Pagination cursor is invalid.',
    });
  }
}
