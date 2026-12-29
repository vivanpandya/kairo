import crypto, { randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import {
  SESSION_COOKIE_LOCAL,
  SESSION_COOKIE_PROD,
  normalizeEmail,
  type AiRuntimeMode,
  type AuthSessionDto,
  type LoginMfaChallengeDto,
  type PasskeyDto,
  type PreferencesDto,
  type PublicUserDto,
  type RecoveryCodesDto,
  type SessionDto,
} from '@kairo/shared';
import type { AppConfig } from '../config/env.js';
import { SessionModel } from '../models/Session.js';
import { UserModel, toPasskeyDto, toPublicUserDto, type PasskeySubdoc } from '../models/User.js';
import type { AuthenticatedPrincipal } from '../types/express.d.js';
import { AppError } from '../utils/AppError.js';
import { getMongoDuplicateKeyErrorCode, sha256Hex } from '../utils/redaction.js';
import type { AuditService } from './auditService.js';
import type { MailService } from './mailService.js';
import type { RateLimitService } from './rateLimitService.js';

const JWT_ISSUER = 'kairo-api';
const JWT_AUDIENCE = 'kairo-web';
const RECOVERY_CODE_COUNT = 10;

export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP baseline)
  timeCost: 2,
  parallelism: 1,
} as const;

// Keep the work comparable on failed lookups without storing a real user's password.
let placeholderHash: Promise<string> | undefined;
function getPlaceholderHash(): Promise<string> {
  placeholderHash ??= argon2.hash(randomBytes(32), ARGON2_OPTIONS).catch((error: unknown) => {
    placeholderHash = undefined;
    throw error;
  });
  return placeholderHash;
}

interface SessionJwtClaims {
  sub: string;
  sid: string;
  cv?: number;
  iss: string;
  aud: string;
  exp: number;
  iat: number;
}

export function getSessionCookieName(config: AppConfig): string {
  return config.isProduction ? SESSION_COOKIE_PROD : SESSION_COOKIE_LOCAL;
}

export function summarizeUserAgent(raw: string | undefined): string {
  if (!raw) return 'Web browser';
  const browser = /Edg\//.test(raw)
    ? 'Edge'
    : /Firefox\//.test(raw)
      ? 'Firefox'
      : /Chrome\//.test(raw)
        ? 'Chrome'
        : /Safari\//.test(raw)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(raw)
    ? 'Windows'
    : /Mac OS X|Macintosh/.test(raw)
      ? 'macOS'
      : /Android/.test(raw)
        ? 'Android'
        : /iPhone|iPad/.test(raw)
          ? 'iOS'
          : /Linux/.test(raw)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

function generateRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i += 1) {
    raw += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly aiMode: AiRuntimeMode,
    private readonly aiModel: string,
    private readonly onSessionRevoked?: (sessionId: string) => void,
    private readonly onAllSessionsRevoked?: (userId: string) => void,
    private readonly deps?: {
      rateLimitService?: RateLimitService;
      mailService?: MailService;
      auditService?: AuditService;
    },
  ) {}

  private signSessionToken(
    userId: string,
    sessionId: string,
    credentialVersion: number,
    expiresAt: Date,
  ): string {
    const expiresInSeconds = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
    return jwt.sign({ sub: userId, sid: sessionId, cv: credentialVersion }, this.config.jwtSecret, {
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: expiresInSeconds,
    });
  }

  private getIdleLimitMs(role: 'user' | 'admin'): number {
    return role === 'admin' ? this.config.adminIdleMs : this.config.sessionIdleMs;
  }

  private async createSessionForUser(params: {
    userId: Types.ObjectId;
    credentialVersion: number;
    role: 'user' | 'admin';
    mfaVerifiedAt: Date | null;
    restrictedRecovery?: boolean;
    userAgent?: string;
  }): Promise<{
    token: string;
    sessionId: string;
    publicHandle: string;
    expiresAt: Date;
    idleExpiresAt: Date;
  }> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.sessionTtlMs);
    const idleExpiresAt = new Date(
      Math.min(expiresAt.getTime(), now.getTime() + this.getIdleLimitMs(params.role)),
    );
    const publicHandle = crypto.randomUUID();

    // Enforce bounded active sessions per user; evict oldest active sessions first.
    const activeSessions = await SessionModel.find({
      userId: params.userId,
      revokedAt: null,
      expiresAt: { $gt: now },
    })
      .sort({ createdAt: -1, _id: -1 })
      .select('_id')
      .lean()
      .exec();

    const maxAllowed = Math.max(1, this.config.maxActiveSessionsPerUser);
    if (activeSessions.length >= maxAllowed) {
      const toEvict = activeSessions.slice(maxAllowed - 1);
      const evictIds = toEvict.map((s) => s._id);
      if (evictIds.length > 0) {
        await SessionModel.updateMany(
          { _id: { $in: evictIds }, revokedAt: null },
          { $set: { revokedAt: now } },
        ).exec();
        for (const s of toEvict) {
          this.onSessionRevoked?.(s._id.toHexString());
        }
        this.deps?.auditService?.record({
          event: 'auth.session_evicted',
          outcome: 'ok',
          actorUserId: params.userId.toHexString(),
        });
      }
    }

    const sessionDoc = await SessionModel.create({
      userId: params.userId,
      credentialVersion: params.credentialVersion,
      publicHandle,
      mfaVerifiedAt: params.mfaVerifiedAt,
      restrictedRecovery: Boolean(params.restrictedRecovery),
      lastActiveAt: now,
      recentAuthAt: now,
      userAgentLabel: summarizeUserAgent(params.userAgent),
      expiresAt,
      revokedAt: null,
    });

    const token = this.signSessionToken(
      params.userId.toHexString(),
      sessionDoc._id.toHexString(),
      params.credentialVersion,
      expiresAt,
    );

    return {
      token,
      sessionId: sessionDoc._id.toHexString(),
      publicHandle,
      expiresAt,
      idleExpiresAt,
    };
  }

  /**
   * Direct registration strictly for isolated `AUTH_FLOW=local-demo`.
   */
  async registerUser(input: {
    displayName: string;
    email: string;
    password: string;
    userAgent?: string;
  }): Promise<{ token: string; session: AuthSessionDto }> {
    if (this.config.authFlow !== 'local-demo') {
      throw new AppError({
        code: 'BAD_REQUEST',
        statusCode: 400,
        message: 'Direct registration is disabled. Please verify your email first.',
      });
    }

    const normalizedEmail = normalizeEmail(input.email);
    const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);

    let user;
    try {
      user = await UserModel.create({
        displayName: input.displayName.trim(),
        normalizedEmail,
        passwordHash,
        emailVerifiedAt: null,
        credentialVersion: 1,
        role: 'user',
      });
    } catch (error) {
      if (getMongoDuplicateKeyErrorCode(error)) {
        throw new AppError({ code: 'EMAIL_TAKEN', statusCode: 409 });
      }
      throw error;
    }

    const createdSession = await this.createSessionForUser({
      userId: user._id,
      credentialVersion: user.credentialVersion,
      role: user.role,
      mfaVerifiedAt: null,
      userAgent: input.userAgent,
    });

    this.deps?.auditService?.record({
      event: 'auth.register_requested',
      outcome: 'ok',
      actorUserId: user._id.toHexString(),
    });

    return {
      token: createdSession.token,
      session: {
        user: toPublicUserDto({ ...user.toObject(), mfaEnabled: false }),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        authFlow: this.config.authFlow,
        sessionExpiresAt: createdSession.expiresAt.toISOString(),
        idleExpiresAt: createdSession.idleExpiresAt.toISOString(),
        mfaVerified: false,
        restrictedRecovery: false,
      },
    };
  }

  /**
   * Privacy-preserving verified registration (`AUTH_FLOW=verified`).
   * Always returns neutrally; never activates an unverified submitter's password.
   */
  async requestVerifiedRegistration(input: { displayName: string; email: string }): Promise<void> {
    const mailService = this.deps?.mailService;
    if (!mailService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }

    const normalizedEmail = normalizeEmail(input.email);
    const now = new Date();
    const rawToken = generateOpaqueToken();
    const tokenDigest = sha256Hex(rawToken);
    const expiresAt = new Date(now.getTime() + this.config.emailVerifyTtlMs);

    const existing = await UserModel.findOne({ normalizedEmail })
      .select('_id emailVerifiedAt')
      .lean()
      .exec();

    if (existing?.emailVerifiedAt) {
      // Existing verified account: do not overwrite password or leak existence.
      this.deps?.auditService?.record({
        event: 'auth.register_requested',
        outcome: 'ok',
        actorUserId: existing._id.toHexString(),
      });
      return;
    }

    if (existing && !existing.emailVerifiedAt) {
      await UserModel.updateOne(
        { _id: existing._id, emailVerifiedAt: null },
        {
          $set: {
            displayName: input.displayName.trim(),
            verificationGrant: { tokenDigest, expiresAt, sentAt: now },
          },
        },
      ).exec();
      await mailService.sendVerificationEmail(normalizedEmail, rawToken);
      this.deps?.auditService?.record({
        event: 'auth.register_requested',
        outcome: 'ok',
        actorUserId: existing._id.toHexString(),
      });
      return;
    }

    try {
      const created = await UserModel.create({
        displayName: input.displayName.trim(),
        normalizedEmail,
        passwordHash: null,
        emailVerifiedAt: null,
        credentialVersion: 1,
        role: 'user',
        verificationGrant: { tokenDigest, expiresAt, sentAt: now },
      });
      await mailService.sendVerificationEmail(normalizedEmail, rawToken);
      this.deps?.auditService?.record({
        event: 'auth.register_requested',
        outcome: 'ok',
        actorUserId: created._id.toHexString(),
      });
    } catch (error) {
      if (getMongoDuplicateKeyErrorCode(error)) {
        // Concurrent signup race: remain neutral.
        return;
      }
      throw error;
    }
  }

  async resendVerification(email: string): Promise<void> {
    const mailService = this.deps?.mailService;
    if (!mailService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
    const normalizedEmail = normalizeEmail(email);
    const now = new Date();
    const rawToken = generateOpaqueToken();
    const tokenDigest = sha256Hex(rawToken);
    const expiresAt = new Date(now.getTime() + this.config.emailVerifyTtlMs);

    const updated = await UserModel.findOneAndUpdate(
      { normalizedEmail, emailVerifiedAt: null },
      { $set: { verificationGrant: { tokenDigest, expiresAt, sentAt: now } } },
      { new: true },
    )
      .select('_id')
      .lean()
      .exec();

    if (updated) {
      await mailService.sendVerificationEmail(normalizedEmail, rawToken);
    }
  }

  async verifyEmailAndSetPassword(input: { token: string; password: string }): Promise<void> {
    const tokenDigest = sha256Hex(input.token);
    const now = new Date();
    const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);

    const updated = await UserModel.findOneAndUpdate(
      {
        emailVerifiedAt: null,
        'verificationGrant.tokenDigest': tokenDigest,
        'verificationGrant.expiresAt': { $gt: now },
      },
      {
        $set: {
          passwordHash,
          emailVerifiedAt: now,
          verificationGrant: null,
        },
        $inc: { credentialVersion: 1 },
      },
      { new: true },
    )
      .select('_id')
      .lean()
      .exec();

    if (!updated) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 400 });
    }

    // Revoke any pre-existing unverified sessions defensively.
    await this.revokeAllSessions(updated._id.toHexString());
    this.deps?.auditService?.record({
      event: 'auth.email_verified',
      outcome: 'ok',
      actorUserId: updated._id.toHexString(),
    });
  }

  async requestPasswordReset(email: string): Promise<void> {
    const mailService = this.deps?.mailService;
    if (!mailService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
    const normalizedEmail = normalizeEmail(email);
    const user = await UserModel.findOne({ normalizedEmail })
      .select('_id emailVerifiedAt credentialVersion passwordHash')
      .lean()
      .exec();

    if (!user) return;
    // Do not send reset for unverified accounts without an active credential in verified mode.
    if (this.config.authFlow === 'verified' && !user.emailVerifiedAt) return;

    const now = new Date();
    const rawToken = generateOpaqueToken();
    const tokenDigest = sha256Hex(rawToken);
    const expiresAt = new Date(now.getTime() + this.config.passwordResetTtlMs);

    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordResetGrant: {
            tokenDigest,
            expiresAt,
            sentAt: now,
            credentialVersion: user.credentialVersion,
          },
        },
      },
    ).exec();

    await mailService.sendPasswordResetEmail(normalizedEmail, rawToken);
    this.deps?.auditService?.record({
      event: 'auth.password_reset_requested',
      outcome: 'ok',
      actorUserId: user._id.toHexString(),
    });
  }

  async resetPasswordWithToken(input: { token: string; password: string }): Promise<void> {
    const tokenDigest = sha256Hex(input.token);
    const now = new Date();

    const candidate = await UserModel.findOne({
      'passwordResetGrant.tokenDigest': tokenDigest,
      'passwordResetGrant.expiresAt': { $gt: now },
    })
      .select('_id normalizedEmail credentialVersion +passwordResetGrant')
      .lean()
      .exec();

    if (!candidate || !candidate.passwordResetGrant) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 400 });
    }

    if (
      candidate.passwordResetGrant.credentialVersion !== undefined &&
      candidate.passwordResetGrant.credentialVersion !== candidate.credentialVersion
    ) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 400 });
    }

    const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);

    // Conditional write ensures single-use consumption even under concurrent races.
    const updated = await UserModel.findOneAndUpdate(
      {
        _id: candidate._id,
        credentialVersion: candidate.credentialVersion,
        'passwordResetGrant.tokenDigest': tokenDigest,
        'passwordResetGrant.expiresAt': { $gt: now },
      },
      {
        $set: {
          passwordHash,
          passwordResetGrant: null,
        },
        $inc: { credentialVersion: 1 },
      },
      { new: true },
    )
      .select('_id normalizedEmail')
      .lean()
      .exec();

    if (!updated) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 400 });
    }

    // Revoke every session and socket; MFA remains intact.
    await this.revokeAllSessions(updated._id.toHexString());
    await this.deps?.mailService
      ?.sendSecurityNotice(
        updated.normalizedEmail,
        'Your Kairo passphrase was changed',
        'Your passphrase was reset and all previous sessions were signed out. Two-factor authentication was not changed.',
      )
      .catch(() => undefined);

    this.deps?.auditService?.record({
      event: 'auth.password_reset_completed',
      outcome: 'ok',
      actorUserId: updated._id.toHexString(),
    });
  }

  async changePassword(input: {
    principal: AuthenticatedPrincipal;
    currentPassword: string;
    newPassword: string;
  }): Promise<void> {
    this.assertRecentAuth(input.principal);
    if (input.principal.mfaEnabled && !input.principal.mfaVerifiedAt) {
      throw new AppError({ code: 'MFA_REQUIRED', statusCode: 403 });
    }

    const user = await UserModel.findById(new Types.ObjectId(input.principal.userId))
      .select('+passwordHash credentialVersion normalizedEmail')
      .exec();
    if (!user || !user.passwordHash) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    let valid = false;
    try {
      valid = await argon2.verify(user.passwordHash, input.currentPassword);
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        statusCode: 401,
        message: 'Current password did not match.',
      });
    }

    const newHash = await argon2.hash(input.newPassword, ARGON2_OPTIONS);
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: { passwordHash: newHash, passwordResetGrant: null },
        $inc: { credentialVersion: 1 },
      },
    ).exec();

    await this.revokeAllSessions(user._id.toHexString());
    this.deps?.auditService?.record({
      event: 'auth.password_changed',
      outcome: 'ok',
      actorUserId: user._id.toHexString(),
    });
  }

  private assertRecentAuth(principal: AuthenticatedPrincipal): void {
    if (Date.now() - principal.recentAuthAt.getTime() > this.config.recentAuthMs) {
      throw new AppError({ code: 'RECENT_AUTH_REQUIRED', statusCode: 403 });
    }
  }

  async loginUser(input: {
    email: string;
    password: string;
    userAgent?: string;
  }): Promise<
    | { kind: 'session'; token: string; session: AuthSessionDto }
    | { kind: 'mfa_challenge'; challenge: LoginMfaChallengeDto }
  > {
    const normalizedEmail = normalizeEmail(input.email);
    const user = await UserModel.findOne({ normalizedEmail })
      .select('+passwordHash +passkeys')
      .exec();

    const hash = user?.passwordHash ?? (await getPlaceholderHash());
    let valid = false;
    try {
      valid = await argon2.verify(hash, input.password);
    } catch {
      valid = false;
    }

    if (!user || !user.passwordHash || !valid) {
      this.deps?.auditService?.record({
        event: 'auth.login_failed',
        outcome: 'denied',
        actorUserId: user?._id.toHexString(),
        code: 'INVALID_CREDENTIALS',
      });
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    if (this.config.authFlow === 'verified' && !user.emailVerifiedAt) {
      this.deps?.auditService?.record({
        event: 'auth.login_failed',
        outcome: 'denied',
        actorUserId: user._id.toHexString(),
        code: 'EMAIL_UNVERIFIED',
      });
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    // Transparently rehash when Argon2 parameters are strengthened.
    if (argon2.needsRehash(user.passwordHash, ARGON2_OPTIONS)) {
      const upgraded = await argon2.hash(input.password, ARGON2_OPTIONS);
      await UserModel.updateOne({ _id: user._id }, { $set: { passwordHash: upgraded } }).exec();
    }

    const passkeys = user.passkeys ?? [];
    if (passkeys.length > 0) {
      const rateLimitService = this.deps?.rateLimitService;
      if (!rateLimitService) {
        throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
      }
      const options = await generateAuthenticationOptions({
        rpID: this.config.webauthnRpId,
        userVerification: 'required',
        allowCredentials: passkeys.map((pk) => ({
          id: pk.credentialId,
          transports: pk.transports as AuthenticatorTransport[],
        })),
      });
      const stored = await rateLimitService.storeWebAuthnChallenge(
        {
          purpose: 'login',
          userId: user._id.toHexString(),
          challenge: options.challenge,
        },
        300,
      );
      this.deps?.auditService?.record({
        event: 'auth.login_mfa_challenge',
        outcome: 'ok',
        actorUserId: user._id.toHexString(),
      });
      return {
        kind: 'mfa_challenge',
        challenge: {
          mfaRequired: true,
          challengeId: stored.challengeId,
          expiresAt: stored.expiresAt.toISOString(),
          options: options as unknown as Record<string, unknown>,
        },
      };
    }

    const createdSession = await this.createSessionForUser({
      userId: user._id,
      credentialVersion: user.credentialVersion,
      role: user.role,
      mfaVerifiedAt: null,
      userAgent: input.userAgent,
    });

    this.deps?.auditService?.record({
      event: 'auth.login_succeeded',
      outcome: 'ok',
      actorUserId: user._id.toHexString(),
    });

    return {
      kind: 'session',
      token: createdSession.token,
      session: {
        user: toPublicUserDto({ ...user.toObject(), mfaEnabled: false }),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        authFlow: this.config.authFlow,
        sessionExpiresAt: createdSession.expiresAt.toISOString(),
        idleExpiresAt: createdSession.idleExpiresAt.toISOString(),
        mfaVerified: false,
        restrictedRecovery: false,
      },
    };
  }

  async verifyToken(
    token: string,
    options: { touchActivity?: boolean } = {},
  ): Promise<AuthenticatedPrincipal> {
    let decoded: SessionJwtClaims;
    try {
      decoded = jwt.verify(token, this.config.jwtSecret, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      }) as SessionJwtClaims;
    } catch {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    if (
      !Number.isSafeInteger(decoded.exp) ||
      !Number.isSafeInteger(decoded.iat) ||
      decoded.exp <= decoded.iat ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.sid !== 'string' ||
      !Types.ObjectId.isValid(decoded.sub) ||
      !Types.ObjectId.isValid(decoded.sid)
    ) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    return this.verifySession(decoded.sub, decoded.sid, {
      tokenCredentialVersion: decoded.cv,
      touchActivity: options.touchActivity,
    });
  }

  async verifySession(
    userId: string,
    sessionId: string,
    options: { tokenCredentialVersion?: number; touchActivity?: boolean } = {},
  ): Promise<AuthenticatedPrincipal> {
    const now = new Date();
    const sessionDoc = await SessionModel.findOne({
      _id: new Types.ObjectId(sessionId),
      userId: new Types.ObjectId(userId),
      revokedAt: null,
      expiresAt: { $gt: now },
    })
      .lean()
      .exec();

    if (!sessionDoc) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    const userDoc = await UserModel.findById(sessionDoc.userId).select('+passkeys').lean().exec();
    if (!userDoc) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    // Invalidate sessions created before a password reset/change or role change.
    if (
      sessionDoc.credentialVersion !== userDoc.credentialVersion ||
      (options.tokenCredentialVersion !== undefined &&
        options.tokenCredentialVersion !== userDoc.credentialVersion)
    ) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    // Server-enforced idle expiry (distinct from absolute session lifetime).
    const idleLimitMs = this.getIdleLimitMs(userDoc.role);
    const lastActiveAt = sessionDoc.lastActiveAt ?? sessionDoc.createdAt;
    const idleExpiresAt = new Date(
      Math.min(sessionDoc.expiresAt.getTime(), lastActiveAt.getTime() + idleLimitMs),
    );
    if (now.getTime() >= idleExpiresAt.getTime()) {
      await SessionModel.updateOne(
        { _id: sessionDoc._id, revokedAt: null },
        { $set: { revokedAt: now } },
      ).exec();
      this.onSessionRevoked?.(sessionDoc._id.toHexString());
      throw new AppError({ code: 'SESSION_IDLE_EXPIRED', statusCode: 401 });
    }

    let effectiveLastActive = lastActiveAt;
    let effectiveIdleExpires = idleExpiresAt;
    if (options.touchActivity) {
      effectiveLastActive = now;
      effectiveIdleExpires = new Date(
        Math.min(sessionDoc.expiresAt.getTime(), now.getTime() + idleLimitMs),
      );
      await SessionModel.updateOne(
        { _id: sessionDoc._id, revokedAt: null },
        { $set: { lastActiveAt: now } },
      ).exec();
    }

    return {
      userId: userDoc._id.toHexString(),
      sessionId: sessionDoc._id.toHexString(),
      sessionHandle: sessionDoc.publicHandle,
      sessionExpiresAt: sessionDoc.expiresAt,
      idleExpiresAt: effectiveIdleExpires,
      lastActiveAt: effectiveLastActive,
      recentAuthAt: sessionDoc.recentAuthAt ?? sessionDoc.createdAt,
      mfaVerifiedAt: sessionDoc.mfaVerifiedAt ?? null,
      mfaEnabled: (userDoc.passkeys?.length ?? 0) > 0,
      mfaRecoveryRequired: Boolean(userDoc.mfaRecoveryRequired),
      restrictedRecovery: Boolean(sessionDoc.restrictedRecovery),
      emailVerified: Boolean(userDoc.emailVerifiedAt),
      credentialVersion: userDoc.credentialVersion,
      displayName: userDoc.displayName,
      email: userDoc.normalizedEmail,
      role: userDoc.role,
      preferences: {
        theme: userDoc.preferences.theme,
        assistantName: userDoc.preferences.assistantName,
        defaultMode: userDoc.preferences.defaultMode,
        reduceMotion: userDoc.preferences.reduceMotion,
      },
      createdAt: userDoc.createdAt,
    };
  }

  async revokeSessionByToken(token: string | undefined): Promise<void> {
    if (!token) return;
    let decoded: Partial<SessionJwtClaims>;
    try {
      decoded = jwt.verify(token, this.config.jwtSecret, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        ignoreExpiration: true,
      }) as Partial<SessionJwtClaims>;
    } catch {
      // An absent or invalid session is already signed out.
      return;
    }
    if (typeof decoded.sid !== 'string' || !Types.ObjectId.isValid(decoded.sid)) return;
    try {
      await this.revokeSession(decoded.sid);
    } catch {
      // Let the user retry if server-side revocation could not be confirmed.
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
  }

  async revokeSession(sessionId: string): Promise<void> {
    if (!Types.ObjectId.isValid(sessionId)) return;
    await SessionModel.updateOne(
      { _id: new Types.ObjectId(sessionId), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
    this.onSessionRevoked?.(sessionId);
  }

  async revokeAllSessions(userId: string): Promise<void> {
    try {
      await SessionModel.updateMany(
        { userId: new Types.ObjectId(userId), revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ).exec();
      this.onAllSessionsRevoked?.(userId);
      this.deps?.auditService?.record({
        event: 'auth.logout_all',
        outcome: 'ok',
        actorUserId: userId,
      });
    } catch {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
  }

  async listUserSessions(userId: string, currentSessionId: string): Promise<SessionDto[]> {
    const now = new Date();
    const docs = await SessionModel.find({
      userId: new Types.ObjectId(userId),
      revokedAt: null,
      expiresAt: { $gt: now },
    })
      .sort({ lastActiveAt: -1, createdAt: -1 })
      .lean()
      .exec();

    return docs.map((s) => ({
      handle: s.publicHandle,
      isCurrent: s._id.toHexString() === currentSessionId,
      mfaVerified: Boolean(s.mfaVerifiedAt),
      restrictedRecovery: Boolean(s.restrictedRecovery),
      userAgentLabel: s.userAgentLabel || 'Web browser',
      createdAt: s.createdAt.toISOString(),
      lastActiveAt: (s.lastActiveAt ?? s.createdAt).toISOString(),
      expiresAt: s.expiresAt.toISOString(),
    }));
  }

  async revokeSessionByHandle(userId: string, handle: string): Promise<void> {
    const revoked = await SessionModel.findOneAndUpdate(
      {
        userId: new Types.ObjectId(userId),
        publicHandle: handle,
        revokedAt: null,
      },
      { $set: { revokedAt: new Date() } },
      { new: true },
    )
      .select('_id')
      .lean()
      .exec();

    if (!revoked) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    this.onSessionRevoked?.(revoked._id.toHexString());
    this.deps?.auditService?.record({
      event: 'auth.session_revoked',
      outcome: 'ok',
      actorUserId: userId,
    });
  }

  // ---- WebAuthn Passkeys & Recovery Codes ----

  async createPasskeyRegistrationOptions(
    principal: AuthenticatedPrincipal,
    label: string,
  ): Promise<{ challengeId: string; expiresAt: string; options: Record<string, unknown> }> {
    this.assertRecentAuth(principal);
    const rateLimitService = this.deps?.rateLimitService;
    if (!rateLimitService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
    const user = await UserModel.findById(new Types.ObjectId(principal.userId))
      .select('+passkeys normalizedEmail displayName')
      .lean()
      .exec();
    if (!user) throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });

    const options = await generateRegistrationOptions({
      rpName: this.config.webauthnRpName,
      rpID: this.config.webauthnRpId,
      userName: user.normalizedEmail,
      userDisplayName: user.displayName,
      userID: new TextEncoder().encode(user._id.toHexString()),
      attestationType: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
      excludeCredentials: (user.passkeys ?? []).map((pk) => ({
        id: pk.credentialId,
        transports: pk.transports as AuthenticatorTransport[],
      })),
    });

    const stored = await rateLimitService.storeWebAuthnChallenge(
      {
        purpose: 'register',
        userId: user._id.toHexString(),
        challenge: options.challenge,
        label,
      },
      300,
    );

    return {
      challengeId: stored.challengeId,
      expiresAt: stored.expiresAt.toISOString(),
      options: options as unknown as Record<string, unknown>,
    };
  }

  async verifyPasskeyRegistration(input: {
    principal: AuthenticatedPrincipal;
    challengeId: string;
    label: string;
    response: RegistrationResponseJSON;
  }): Promise<PasskeyDto> {
    this.assertRecentAuth(input.principal);
    const rateLimitService = this.deps?.rateLimitService;
    if (!rateLimitService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }

    const challenge = await rateLimitService.consumeWebAuthnChallenge(input.challengeId);
    if (
      !challenge ||
      challenge.purpose !== 'register' ||
      challenge.userId !== input.principal.userId
    ) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 400 });
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: input.response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: this.config.webauthnOrigin,
        expectedRPID: this.config.webauthnRpId,
        requireUserVerification: true,
      });
    } catch {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 422,
        message: 'Passkey verification failed.',
      });
    }

    if (!verification.verified || !verification.registrationInfo) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 422,
        message: 'Passkey verification failed.',
      });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const now = new Date();
    const passkey: PasskeySubdoc = {
      handle: crypto.randomUUID(),
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports ?? [],
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      label: challenge.label || input.label || 'Passkey',
      createdAt: now,
      lastUsedAt: null,
    };

    const existing = await UserModel.exists({
      _id: new Types.ObjectId(input.principal.userId),
      'passkeys.credentialId': passkey.credentialId,
    }).exec();
    if (existing) {
      throw new AppError({
        code: 'CONFLICT',
        statusCode: 409,
        message: 'This passkey is already registered.',
      });
    }

    await UserModel.updateOne(
      { _id: new Types.ObjectId(input.principal.userId) },
      {
        $push: { passkeys: passkey },
        $set: { mfaRecoveryRequired: false },
      },
    ).exec();

    // Mark current session MFA-verified and exit restricted recovery mode.
    await SessionModel.updateOne(
      { _id: new Types.ObjectId(input.principal.sessionId) },
      { $set: { mfaVerifiedAt: now, restrictedRecovery: false, recentAuthAt: now } },
    ).exec();

    this.deps?.auditService?.record({
      event: 'auth.passkey_enrolled',
      outcome: 'ok',
      actorUserId: input.principal.userId,
    });

    return toPasskeyDto(passkey);
  }

  async listPasskeys(userId: string): Promise<PasskeyDto[]> {
    const user = await UserModel.findById(new Types.ObjectId(userId))
      .select('+passkeys')
      .lean()
      .exec();
    if (!user) throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    return (user.passkeys ?? []).map(toPasskeyDto);
  }

  async removePasskey(principal: AuthenticatedPrincipal, handle: string): Promise<void> {
    this.assertRecentAuth(principal);
    if (principal.mfaEnabled && !principal.mfaVerifiedAt) {
      throw new AppError({ code: 'MFA_REQUIRED', statusCode: 403 });
    }

    const user = await UserModel.findById(new Types.ObjectId(principal.userId))
      .select('+passkeys role')
      .lean()
      .exec();
    if (!user) throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });

    const passkeys = user.passkeys ?? [];
    const target = passkeys.find((pk) => pk.handle === handle);
    if (!target) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }

    if (user.role === 'admin' && passkeys.length <= 1) {
      throw new AppError({ code: 'FACTOR_RETENTION', statusCode: 409 });
    }

    await UserModel.updateOne({ _id: user._id }, { $pull: { passkeys: { handle } } }).exec();

    this.deps?.auditService?.record({
      event: 'auth.passkey_removed',
      outcome: 'ok',
      actorUserId: principal.userId,
    });
  }

  async verifyLoginPasskey(input: {
    challengeId: string;
    response: AuthenticationResponseJSON;
    userAgent?: string;
  }): Promise<{ token: string; session: AuthSessionDto }> {
    const rateLimitService = this.deps?.rateLimitService;
    if (!rateLimitService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }
    const challenge = await rateLimitService.consumeWebAuthnChallenge(input.challengeId);
    if (!challenge || challenge.purpose !== 'login') {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 401 });
    }

    const user = await UserModel.findById(new Types.ObjectId(challenge.userId))
      .select('+passkeys')
      .exec();
    if (!user) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    const passkey = (user.passkeys ?? []).find((pk) => pk.credentialId === input.response.id);
    if (!passkey) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: input.response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: this.config.webauthnOrigin,
        expectedRPID: this.config.webauthnRpId,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter,
          transports: passkey.transports as AuthenticatorTransport[],
        },
        requireUserVerification: true,
      });
    } catch {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    if (!verification.verified) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    const now = new Date();
    await UserModel.updateOne(
      { _id: user._id, 'passkeys.handle': passkey.handle },
      {
        $set: {
          'passkeys.$.counter': verification.authenticationInfo.newCounter,
          'passkeys.$.lastUsedAt': now,
        },
      },
    ).exec();

    const createdSession = await this.createSessionForUser({
      userId: user._id,
      credentialVersion: user.credentialVersion,
      role: user.role,
      mfaVerifiedAt: now,
      userAgent: input.userAgent,
    });

    this.deps?.auditService?.record({
      event: 'auth.passkey_verified',
      outcome: 'ok',
      actorUserId: user._id.toHexString(),
    });

    return {
      token: createdSession.token,
      session: {
        user: toPublicUserDto({ ...user.toObject(), mfaEnabled: true }),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        authFlow: this.config.authFlow,
        sessionExpiresAt: createdSession.expiresAt.toISOString(),
        idleExpiresAt: createdSession.idleExpiresAt.toISOString(),
        mfaVerified: true,
        restrictedRecovery: false,
      },
    };
  }

  async regenerateRecoveryCodes(principal: AuthenticatedPrincipal): Promise<RecoveryCodesDto> {
    this.assertRecentAuth(principal);
    if (!principal.mfaEnabled || !principal.mfaVerifiedAt) {
      throw new AppError({ code: 'MFA_REQUIRED', statusCode: 403 });
    }

    const now = new Date();
    const plainCodes: string[] = [];
    const subdocs = [];
    for (let i = 0; i < RECOVERY_CODE_COUNT; i += 1) {
      const code = generateRecoveryCode();
      plainCodes.push(code);
      subdocs.push({
        handle: crypto.randomUUID(),
        digest: sha256Hex(code),
        usedAt: null,
        createdAt: now,
      });
    }

    await UserModel.updateOne(
      { _id: new Types.ObjectId(principal.userId) },
      { $set: { recoveryCodes: subdocs } },
    ).exec();

    this.deps?.auditService?.record({
      event: 'auth.recovery_codes_regenerated',
      outcome: 'ok',
      actorUserId: principal.userId,
    });

    return { codes: plainCodes, generatedAt: now.toISOString() };
  }

  async redeemRecoveryCode(input: {
    challengeId: string;
    code: string;
    userAgent?: string;
  }): Promise<{ token: string; session: AuthSessionDto }> {
    const rateLimitService = this.deps?.rateLimitService;
    if (!rateLimitService) {
      throw new AppError({ code: 'DEPENDENCY_UNAVAILABLE', statusCode: 503 });
    }

    const pending = await rateLimitService.peekWebAuthnChallenge(input.challengeId);
    if (!pending || pending.purpose !== 'login') {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 401 });
    }

    const normalizedCode = input.code.trim().toUpperCase();
    const digest = sha256Hex(normalizedCode);
    const now = new Date();

    // Atomically mark a single unused code as used.
    const updated = await UserModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(pending.userId),
        recoveryCodes: { $elemMatch: { digest, usedAt: null } },
      },
      {
        $set: {
          'recoveryCodes.$.usedAt': now,
          mfaRecoveryRequired: true,
        },
      },
      { new: true },
    )
      .select('+passkeys')
      .lean()
      .exec();

    if (!updated) {
      throw new AppError({ code: 'INVALID_TOKEN', statusCode: 401 });
    }

    await rateLimitService.consumeWebAuthnChallenge(input.challengeId);

    const createdSession = await this.createSessionForUser({
      userId: updated._id,
      credentialVersion: updated.credentialVersion,
      role: updated.role,
      mfaVerifiedAt: null,
      restrictedRecovery: true,
      userAgent: input.userAgent,
    });

    await this.deps?.mailService
      ?.sendSecurityNotice(
        updated.normalizedEmail,
        'A Kairo recovery code was used',
        'A single-use recovery code was redeemed on your account. Please enroll a new passkey in Settings.',
      )
      .catch(() => undefined);

    this.deps?.auditService?.record({
      event: 'auth.recovery_code_used',
      outcome: 'ok',
      actorUserId: updated._id.toHexString(),
    });

    return {
      token: createdSession.token,
      session: {
        user: toPublicUserDto({
          ...updated,
          mfaEnabled: (updated.passkeys?.length ?? 0) > 0,
        }),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        authFlow: this.config.authFlow,
        sessionExpiresAt: createdSession.expiresAt.toISOString(),
        idleExpiresAt: createdSession.idleExpiresAt.toISOString(),
        mfaVerified: false,
        restrictedRecovery: true,
      },
    };
  }

  async updatePreferences(userId: string, patch: Partial<PreferencesDto>): Promise<PublicUserDto> {
    const update: Record<string, unknown> = {};
    if (patch.theme !== undefined) update['preferences.theme'] = patch.theme;
    if (patch.assistantName !== undefined)
      update['preferences.assistantName'] = patch.assistantName;
    if (patch.defaultMode !== undefined) update['preferences.defaultMode'] = patch.defaultMode;
    if (patch.reduceMotion !== undefined) update['preferences.reduceMotion'] = patch.reduceMotion;

    const updated = await UserModel.findByIdAndUpdate(
      new Types.ObjectId(userId),
      { $set: update },
      { new: true, runValidators: true },
    )
      .select('+passkeys')
      .lean()
      .exec();

    if (!updated) {
      throw new AppError({ code: 'NOT_FOUND', statusCode: 404 });
    }
    return toPublicUserDto(updated);
  }

  toSessionDto(principal: AuthenticatedPrincipal): AuthSessionDto {
    return {
      user: {
        id: principal.userId,
        displayName: principal.displayName,
        email: principal.email,
        role: principal.role,
        emailVerified: principal.emailVerified,
        mfaEnabled: principal.mfaEnabled,
        mfaRecoveryRequired: principal.mfaRecoveryRequired,
        preferences: principal.preferences,
        createdAt: principal.createdAt.toISOString(),
      },
      aiMode: this.aiMode,
      aiModel: this.aiModel,
      authFlow: this.config.authFlow,
      sessionExpiresAt: principal.sessionExpiresAt.toISOString(),
      idleExpiresAt: principal.idleExpiresAt.toISOString(),
      mfaVerified: Boolean(principal.mfaVerifiedAt),
      restrictedRecovery: principal.restrictedRecovery,
    };
  }
}
