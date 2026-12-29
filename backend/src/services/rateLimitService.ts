import crypto from 'node:crypto';
import type { AppConfig } from '../config/env.js';
import type { RedisStore } from '../config/redis.js';
import { AppError } from '../utils/AppError.js';
import { getSecondsUntilNextUtcMidnight, getUtcDayKey, sha256Hex } from '../utils/redaction.js';

// Atomic INCR + PEXPIRE on first hit so counters always expire.
const INCR_WITH_TTL_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

// Atomic decrement floored at 0 for releasing reservations.
const SAFE_DECR_LUA = `
local current = tonumber(redis.call("GET", KEYS[1]) or "0")
if current <= 0 then
  return 0
end
return redis.call("DECR", KEYS[1])
`;

// Atomic ticket lookup and deletion for single-use socket tickets.
const GET_AND_DEL_LUA = `
local val = redis.call("GET", KEYS[1])
if val then
  redis.call("DEL", KEYS[1])
end
return val
`;

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export interface ChatReservation {
  release: () => Promise<void>;
}

export interface SocketTicketPayload {
  userId: string;
  sessionId: string;
}

export class RateLimitService {
  constructor(
    private readonly redis: RedisStore,
    private readonly config: AppConfig,
  ) {}

  private ensureReady(): void {
    if (!this.redis.isReady()) {
      throw new AppError({
        code: 'DEPENDENCY_UNAVAILABLE',
        statusCode: 503,
        message: 'Rate limit service is temporarily unavailable.',
      });
    }
  }

  private async incrementWithTtl(
    key: string,
    windowSeconds: number,
  ): Promise<{ count: number; ttl: number }> {
    this.ensureReady();
    try {
      const result = (await this.redis.client.eval(INCR_WITH_TTL_LUA, {
        keys: [key],
        arguments: [String(Math.max(1, Math.floor(windowSeconds)))],
      })) as [number, number];
      return { count: Number(result[0]), ttl: Math.max(1, Number(result[1])) };
    } catch (err) {
      throw new AppError({
        code: 'DEPENDENCY_UNAVAILABLE',
        statusCode: 503,
        message: 'Rate limit service is temporarily unavailable.',
        cause: err,
      });
    }
  }

  private async safeDecrement(key: string): Promise<void> {
    if (!this.redis.isReady()) return;
    await this.redis.client
      .eval(SAFE_DECR_LUA, { keys: [key], arguments: [] })
      .catch(() => undefined);
  }

  async checkAuthLimit(ip: string, normalizedEmail?: string): Promise<void> {
    const ipKey = this.redis.key('rl', 'auth', 'ip', sha256Hex(ip));
    const ipResult = await this.incrementWithTtl(ipKey, this.config.authLimitWindowSeconds);
    if (ipResult.count > this.config.authIpLimitMax) {
      throw new AppError({
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfterSeconds: ipResult.ttl,
        message: `Too many authentication attempts. Try again in ${ipResult.ttl} seconds.`,
      });
    }

    if (normalizedEmail) {
      const acctKey = this.redis.key('rl', 'auth', 'acct', sha256Hex(normalizedEmail));
      const acctResult = await this.incrementWithTtl(acctKey, this.config.authLimitWindowSeconds);
      if (acctResult.count > this.config.authAccountLimitMax) {
        throw new AppError({
          code: 'RATE_LIMITED',
          statusCode: 429,
          retryAfterSeconds: acctResult.ttl,
          message: `Too many authentication attempts. Try again in ${acctResult.ttl} seconds.`,
        });
      }
    }
  }

  async checkTransportLimit(userId: string): Promise<void> {
    // Cheap transport flood guard (separate from model generation budget).
    const key = this.redis.key('rl', 'transport', userId);
    const result = await this.incrementWithTtl(key, 60);
    if (result.count > 120) {
      throw new AppError({
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfterSeconds: result.ttl,
      });
    }
  }

  /**
   * Reserves user RPM, project RPM, project daily cap, and concurrency slot
   * atomically in Redis before starting fresh AI generation.
   * Call `release()` if generation never begins (e.g., race lost or DB write failed).
   */
  async reserveGenerationBudget(userId: string): Promise<ChatReservation> {
    const now = new Date();
    const userKey = this.redis.key('rl', 'chat', 'user', userId);
    const projectRpmKey = this.redis.key('rl', 'chat', 'project', 'rpm');
    const projectDayKey = this.redis.key('rl', 'chat', 'project', 'day', getUtcDayKey(now));
    const concurrentKey = this.redis.key('rl', 'chat', 'concurrent');
    const dayTtl = getSecondsUntilNextUtcMidnight(now);

    const incrementedKeys: string[] = [];
    const rollback = async () => {
      for (const k of incrementedKeys) {
        await this.safeDecrement(k);
      }
    };

    try {
      const userRes = await this.incrementWithTtl(userKey, 60);
      incrementedKeys.push(userKey);
      if (userRes.count > this.config.aiUserRpm) {
        await rollback();
        throw new AppError({
          code: 'RATE_LIMITED',
          statusCode: 429,
          retryAfterSeconds: userRes.ttl,
        });
      }

      const projectRpmRes = await this.incrementWithTtl(projectRpmKey, 60);
      incrementedKeys.push(projectRpmKey);
      if (projectRpmRes.count > this.config.aiProjectRpm) {
        await rollback();
        throw new AppError({
          code: 'PROJECT_BUDGET_EXCEEDED',
          statusCode: 429,
          retryAfterSeconds: projectRpmRes.ttl,
        });
      }

      const projectDayRes = await this.incrementWithTtl(projectDayKey, dayTtl);
      incrementedKeys.push(projectDayKey);
      if (projectDayRes.count > this.config.aiProjectDailyCap) {
        await rollback();
        throw new AppError({
          code: 'PROJECT_BUDGET_EXCEEDED',
          statusCode: 429,
          retryAfterSeconds: dayTtl,
        });
      }

      const concRes = await this.incrementWithTtl(
        concurrentKey,
        Math.ceil(this.config.aiDeadlineMs / 1000) + 30,
      );
      incrementedKeys.push(concurrentKey);
      if (concRes.count > this.config.aiMaxConcurrent) {
        await rollback();
        throw new AppError({
          code: 'RATE_LIMITED',
          statusCode: 429,
          retryAfterSeconds: 5,
          message: 'Kairo is handling other requests right now. Please try again in a few seconds.',
        });
      }

      let released = false;
      return {
        release: async () => {
          if (released) return;
          released = true;
          await rollback();
        },
      };
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      await rollback();
      throw new AppError({
        code: 'DEPENDENCY_UNAVAILABLE',
        statusCode: 503,
        cause: error,
      });
    }
  }

  async acquireConcurrencyOnly(userId: string): Promise<() => Promise<void>> {
    void userId;
    const concurrentKey = this.redis.key('rl', 'chat', 'concurrent');
    const concRes = await this.incrementWithTtl(
      concurrentKey,
      Math.ceil(this.config.aiDeadlineMs / 1000) + 30,
    );
    if (concRes.count > this.config.aiMaxConcurrent) {
      await this.safeDecrement(concurrentKey);
      throw new AppError({
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfterSeconds: 5,
        message: 'Kairo is handling other requests right now. Please try again in a few seconds.',
      });
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await this.safeDecrement(concurrentKey);
    };
  }

  async issueSocketTicket(
    payload: SocketTicketPayload,
    ttlSeconds = 30,
  ): Promise<{ ticket: string; expiresAt: Date }> {
    this.ensureReady();
    const counter = await this.incrementWithTtl(
      this.redis.key('rl', 'socket-ticket', payload.userId),
      60,
    );
    if (counter.count > 30) {
      throw new AppError({ code: 'RATE_LIMITED', statusCode: 429, retryAfterSeconds: counter.ttl });
    }
    const ticket = crypto.randomBytes(32).toString('base64url');
    const digest = sha256Hex(ticket);
    const key = this.redis.key('ticket', 'ws', digest);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.redis.client.set(key, JSON.stringify(payload), { EX: ttlSeconds });
    return { ticket, expiresAt };
  }

  async consumeSocketTicket(ticket: string): Promise<SocketTicketPayload | null> {
    if (!ticket || typeof ticket !== 'string' || ticket.length < 16 || ticket.length > 200) {
      return null;
    }
    this.ensureReady();
    const digest = sha256Hex(ticket);
    const key = this.redis.key('ticket', 'ws', digest);
    const raw = (await this.redis.client.eval(GET_AND_DEL_LUA, {
      keys: [key],
      arguments: [],
    })) as string | null;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { userId?: unknown; sessionId?: unknown };
      if (typeof parsed.userId !== 'string' || typeof parsed.sessionId !== 'string') {
        return null;
      }
      return { userId: parsed.userId, sessionId: parsed.sessionId };
    } catch {
      return null;
    }
  }

  async checkActionLimit(
    scope: 'register' | 'verify' | 'forgot' | 'reset' | 'mfa' | 'recovery',
    ip: string,
    accountKey?: string,
    maxPerWindow = 10,
    windowSeconds = 900,
  ): Promise<void> {
    const ipKey = this.redis.key('rl', scope, 'ip', sha256Hex(ip));
    const ipRes = await this.incrementWithTtl(ipKey, windowSeconds);
    if (ipRes.count > maxPerWindow) {
      throw new AppError({
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfterSeconds: ipRes.ttl,
      });
    }
    if (accountKey) {
      const acctKey = this.redis.key('rl', scope, 'acct', sha256Hex(accountKey));
      const acctRes = await this.incrementWithTtl(acctKey, windowSeconds);
      if (acctRes.count > maxPerWindow) {
        throw new AppError({
          code: 'RATE_LIMITED',
          statusCode: 429,
          retryAfterSeconds: acctRes.ttl,
        });
      }
    }
  }

  async storeWebAuthnChallenge(
    payload: {
      purpose: 'register' | 'login';
      userId: string;
      challenge: string;
      label?: string;
    },
    ttlSeconds = 300,
  ): Promise<{ challengeId: string; expiresAt: Date }> {
    this.ensureReady();
    const challengeId = crypto.randomUUID();
    const key = this.redis.key('mfa', 'challenge', challengeId);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.redis.client.set(key, JSON.stringify(payload), { EX: ttlSeconds });
    return { challengeId, expiresAt };
  }

  async peekWebAuthnChallenge(challengeId: string): Promise<{
    purpose: 'register' | 'login';
    userId: string;
    challenge: string;
    label?: string;
  } | null> {
    if (!challengeId) return null;
    this.ensureReady();
    const raw = await this.redis.client.get(this.redis.key('mfa', 'challenge', challengeId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as {
        purpose: 'register' | 'login';
        userId: string;
        challenge: string;
        label?: string;
      };
    } catch {
      return null;
    }
  }

  async consumeWebAuthnChallenge(challengeId: string): Promise<{
    purpose: 'register' | 'login';
    userId: string;
    challenge: string;
    label?: string;
  } | null> {
    if (!challengeId) return null;
    this.ensureReady();
    const key = this.redis.key('mfa', 'challenge', challengeId);
    const raw = (await this.redis.client.eval(GET_AND_DEL_LUA, {
      keys: [key],
      arguments: [],
    })) as string | null;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        purpose?: unknown;
        userId?: unknown;
        challenge?: unknown;
        label?: unknown;
      };
      if (
        (parsed.purpose !== 'register' && parsed.purpose !== 'login') ||
        typeof parsed.userId !== 'string' ||
        typeof parsed.challenge !== 'string'
      ) {
        return null;
      }
      return {
        purpose: parsed.purpose,
        userId: parsed.userId,
        challenge: parsed.challenge,
        label: typeof parsed.label === 'string' ? parsed.label : undefined,
      };
    } catch {
      return null;
    }
  }

  async getJsonCache<T>(cacheKeyParts: string[]): Promise<T | null> {
    if (!this.redis.isReady()) return null;
    try {
      const raw = await this.redis.client.get(this.redis.key(...cacheKeyParts));
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJsonCache<T>(cacheKeyParts: string[], value: T, ttlSeconds: number): Promise<void> {
    if (!this.redis.isReady()) return;
    try {
      await this.redis.client.set(this.redis.key(...cacheKeyParts), JSON.stringify(value), {
        EX: Math.max(1, Math.floor(ttlSeconds)),
      });
    } catch {
      // Cache failures must not break read paths.
    }
  }
}
