import { describe, expect, it } from 'vitest';
import {
  buildBoundedContext,
  formatStatelessPrompt,
  getModeInstruction,
} from '../../../backend/src/services/ai/buildContext.js';
import { escapeRegex, sanitizeUrlForLogs } from '../../../backend/src/utils/redaction.js';
import { decodeCursor, encodeCursor } from '../../../backend/src/utils/cursor.js';

describe('buildBoundedContext', () => {
  it('orders pairs chronologically and drops oldest pairs beyond maxCodePoints', () => {
    const newestFirst = [
      { userText: 'q3', assistantText: 'a3' },
      { userText: 'q2', assistantText: 'a2' },
      { userText: 'q1-very-long-' + 'x'.repeat(100), assistantText: 'a1' },
    ];
    const ctx = buildBoundedContext({
      mode: 'professional',
      completedTurnsNewestFirst: newestFirst,
      currentPrompt: 'current',
      maxPairs: 10,
      maxCodePoints: 30,
    });
    expect(ctx.history.map((h) => h.userText)).toEqual(['q2', 'q3']);
    const formatted = formatStatelessPrompt(ctx);
    expect(formatted.indexOf('User: q2')).toBeLessThan(formatted.indexOf('User: q3'));
    expect(formatted).toContain('Current user message:\ncurrent');
  });

  it('caps history to maxPairs and keeps mode templates distinct', () => {
    const newestFirst = Array.from({ length: 15 }, (_, idx) => ({
      userText: `u${idx}`,
      assistantText: `a${idx}`,
    }));
    const ctx = buildBoundedContext({
      mode: 'creative',
      completedTurnsNewestFirst: newestFirst,
      currentPrompt: 'hello',
      maxPairs: 10,
      maxCodePoints: 5000,
    });
    expect(ctx.history).toHaveLength(10);
    expect(ctx.history[0]?.userText).toBe('u9');
    expect(ctx.history[9]?.userText).toBe('u0');
    expect(getModeInstruction('casual')).not.toBe(getModeInstruction('professional'));
  });
});

describe('cursor and redaction utilities', () => {
  it('round-trips timestamp + ObjectId cursor tokens and rejects garbage', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const id = '507f1f77bcf86cd799439011';
    const token = encodeCursor(now, id);
    const decoded = decodeCursor(token);
    expect(decoded.ts.toISOString()).toBe(now.toISOString());
    expect(decoded.id.toHexString()).toBe(id);
    expect(() => decodeCursor('not-valid')).toThrow();
  });

  it('escapes regex metacharacters and strips query strings from logs', () => {
    expect(escapeRegex('a+b*(c)?[d]')).toBe('a\\+b\\*\\(c\\)\\?\\[d\\]');
    expect(sanitizeUrlForLogs('/api/v1/conversations?q=secret&limit=10')).toBe(
      '/api/v1/conversations?[REDACTED]',
    );
  });
});
