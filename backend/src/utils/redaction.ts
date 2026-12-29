import crypto from 'node:crypto';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeUrlForLogs(url: string): string {
  const qIndex = url.indexOf('?');
  return qIndex === -1 ? url : `${url.slice(0, qIndex)}?[REDACTED]`;
}

export function getMongoDuplicateKeyErrorCode(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const maybeMongo = err as { code?: unknown };
  return maybeMongo.code === 11000;
}

export function getUtcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function getSecondsUntilNextUtcMidnight(now: Date): number {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}
