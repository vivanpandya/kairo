import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { isCommonPassword } from '@kairo/shared';
import { loadConfig } from '../../../backend/src/config/env.js';
import type { AppLogger } from '../../../backend/src/config/logger.js';
import type { RedisStore } from '../../../backend/src/config/redis.js';
import { createCsrfGuard } from '../../../backend/src/middleware/csrfGuard.js';
import { createRequireAdmin } from '../../../backend/src/middleware/requireAdmin.js';
import { AuditService } from '../../../backend/src/services/auditService.js';
import { AuthService, summarizeUserAgent } from '../../../backend/src/services/authService.js';
import { InMemoryMailAdapter, MailService } from '../../../backend/src/services/mailService.js';
import { RateLimitService } from '../../../backend/src/services/rateLimitService.js';

const config = loadConfig({
  NODE_ENV: 'test',
  APP_ORIGIN: 'https://web.example',
  JWT_SECRET: 'test-only-placeholder-used-for-unit-tests',
});
const guard = createCsrfGuard(config);

function guardResult(origin: string, contentType: string) {
  const headers: Record<string, string> = {
    origin,
    'content-type': contentType,
    'x-kairo-client': 'web',
    'content-length': '10',
  };
  const next = vi.fn();
  guard(
    { method: 'POST', get: (name: string) => headers[name.toLowerCase()] } as Request,
    {} as Response,
    next,
  );
  expect(next).toHaveBeenCalledTimes(1);
  return next.mock.calls[0]?.[0];
}

describe('Kairo security boundaries', () => {
  it('accepts JSON with a charset and the exact application origin', () => {
    expect(guardResult('https://web.example', 'application/json; charset=UTF-8')).toBeUndefined();
  });

  it('rejects different origins and non-JSON media types', () => {
    expect(guardResult('https://web.example/', 'application/json')).toMatchObject({
      statusCode: 403,
    });
    expect(guardResult('https://web.example', 'application/json-seq')).toMatchObject({
      statusCode: 415,
    });
  });

  it('rejects credential-bearing origins and insecure production config', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        APP_ORIGIN: 'https://demo@web.example',
        JWT_SECRET: config.jwtSecret,
      }),
    ).toThrow(/credentials/);

    const validProdBase = {
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://kairo.example.com',
      WEBAUTHN_ORIGIN: 'https://kairo.example.com',
      JWT_SECRET: config.jwtSecret,
      AI_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'fake-key-for-validation',
      AUTH_FLOW: 'verified',
      MAIL_TRANSPORT: 'webhook',
      MAIL_WEBHOOK_URL: 'https://mail.example.com/send',
      MAIL_API_KEY: 'fake-mail-key',
    };

    expect(loadConfig(validProdBase).authFlow).toBe('verified');
    expect(() => loadConfig({ ...validProdBase, AUTH_FLOW: 'local-demo' })).toThrow(/AUTH_FLOW/);
    expect(() => loadConfig({ ...validProdBase, MAIL_TRANSPORT: 'memory' })).toThrow(
      /MAIL_TRANSPORT/,
    );
    expect(() =>
      loadConfig({ ...validProdBase, WEBAUTHN_ORIGIN: 'http://kairo.example.com' }),
    ).toThrow(/WEBAUTHN_ORIGIN/);
    expect(() =>
      loadConfig({ ...validProdBase, MAIL_WEBHOOK_URL: 'http://mail.example.com/send' }),
    ).toThrow(/MAIL_WEBHOOK_URL/);
    expect(() => loadConfig({ ...validProdBase, MAIL_API_KEY: '' })).toThrow(/MAIL_API_KEY/);
  });

  it('blocks common weak passphrases and keyboard patterns', () => {
    expect(isCommonPassword('password12345678')).toBe(true);
    expect(isCommonPassword('password 1234 5678')).toBe(true);
    expect(isCommonPassword('aaaaaaaaaaaaaaaa')).toBe(true);
    expect(isCommonPassword('12345678901234567890')).toBe(true);
    expect(isCommonPassword('citrus harbor lantern orbit 42')).toBe(false);
  });

  it('summarizes user agents cleanly without leaking raw headers', () => {
    expect(summarizeUserAgent(undefined)).toBe('Web browser');
    expect(summarizeUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/130.0')).toBe(
      'Chrome on Windows',
    );
    expect(summarizeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/18')).toBe(
      'Safari on macOS',
    );
    expect(summarizeUserAgent('Mozilla/5.0 (Linux; Android 14) Edg/130')).toBe('Edge on Android');
  });

  it('emits allowlisted audit logs with pseudonymous actorRef only', () => {
    const info = vi.fn();
    const audit = new AuditService({ info } as unknown as AppLogger);
    audit.record({
      event: 'auth.login_succeeded',
      outcome: 'ok',
      traceId: 'trace-123',
      actorUserId: '507f1f77bcf86cd799439011',
    });
    expect(info).toHaveBeenCalledTimes(1);
    const [payload] = info.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload.audit).toBe(true);
    expect(payload.event).toBe('auth.login_succeeded');
    expect(payload.actorRef).toMatch(/^[a-f0-9]{16}$/);
    expect(JSON.stringify(payload)).not.toContain('507f1f77bcf86cd799439011');
  });

  it('places verification and reset tokens in URL fragments, never query strings', async () => {
    const adapter = new InMemoryMailAdapter();
    const mail = new MailService(config, adapter);
    await mail.sendVerificationEmail('alice@example.com', 'tok-verify-123');
    await mail.sendPasswordResetEmail('alice@example.com', 'tok-reset-456');
    const verifyMsg = adapter.findLatestFor('alice@example.com', 'verify-email');
    const resetMsg = adapter.findLatestFor('alice@example.com', 'password-reset');
    expect(verifyMsg?.actionUrl).toBe('https://web.example/verify-email#token=tok-verify-123');
    expect(resetMsg?.actionUrl).toBe('https://web.example/reset-password#token=tok-reset-456');
    expect(verifyMsg?.text).not.toContain('?token=');
    expect(resetMsg?.text).not.toContain('?token=');
  });

  it('enforces role and MFA requirements on requireAdmin', () => {
    const strictAdmin = createRequireAdmin(true);
    const run = (auth?: Partial<NonNullable<Request['auth']>>) => {
      const next = vi.fn();
      strictAdmin({ auth } as Request, {} as Response, next);
      return next.mock.calls[0]?.[0];
    };

    expect(run(undefined)).toMatchObject({ statusCode: 401 });
    expect(run({ role: 'user', mfaEnabled: false, mfaVerifiedAt: null })).toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
    });
    expect(
      run({ role: 'admin', mfaEnabled: false, mfaVerifiedAt: null, restrictedRecovery: false }),
    ).toMatchObject({ code: 'MFA_REQUIRED', statusCode: 403 });
    expect(
      run({
        role: 'admin',
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
        restrictedRecovery: true,
      }),
    ).toMatchObject({ code: 'MFA_REQUIRED', statusCode: 403 });
    expect(
      run({
        role: 'admin',
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
        restrictedRecovery: false,
      }),
    ).toBeUndefined();
  });

  it('requires an expiration in an otherwise well-formed session', async () => {
    const service = new AuthService(config, 'test', 'test');
    const lookup = vi.spyOn(service, 'verifySession');
    const cookie = jwt.sign({ sub: 'a'.repeat(24), sid: 'b'.repeat(24) }, config.jwtSecret, {
      issuer: 'kairo-api',
      audience: 'kairo-web',
    });
    await expect(service.verifyToken(cookie)).rejects.toMatchObject({ statusCode: 401 });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('distinguishes an invalid logout cookie from a failed revocation write', async () => {
    const service = new AuthService(config, 'test', 'test');
    const write = vi
      .spyOn(service, 'revokeSession')
      .mockRejectedValue(new Error('fake test outage'));
    await expect(service.revokeSessionByToken('invalid')).resolves.toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    const cookie = jwt.sign({ sub: 'a'.repeat(24), sid: 'b'.repeat(24) }, config.jwtSecret, {
      issuer: 'kairo-api',
      audience: 'kairo-web',
      expiresIn: 60,
    });
    await expect(service.revokeSessionByToken(cookie)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      statusCode: 503,
    });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('limits new tickets before storing another one and returns a delay', async () => {
    const set = vi.fn();
    const redis = {
      isReady: () => true,
      key: (...args: string[]) => args.join(':'),
      client: { eval: async () => [31, 19], set },
    } as unknown as RedisStore;
    const limits = new RateLimitService(redis, config);
    await expect(limits.issueSocketTicket({ userId: 'u', sessionId: 's' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryAfterSeconds: 19,
    });
    expect(set).not.toHaveBeenCalled();
  });
});
