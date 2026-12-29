import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import {
  SESSION_COOKIE_LOCAL,
  SESSION_COOKIE_PROD,
  normalizeEmail,
  type AiRuntimeMode,
  type AuthSessionDto,
  type PreferencesDto,
  type PublicUserDto,
} from '@kairo/shared';
import type { AppConfig } from '../config/env.js';
import { SessionModel } from '../models/Session.js';
import { UserModel, toPublicUserDto } from '../models/User.js';
import type { AuthenticatedPrincipal } from '../types/express.d.js';
import { AppError } from '../utils/AppError.js';
import { getMongoDuplicateKeyErrorCode } from '../utils/redaction.js';

const JWT_ISSUER = 'kairo-api';
const JWT_AUDIENCE = 'kairo-web';

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP baseline)
  timeCost: 2,
  parallelism: 1,
} as const;

interface SessionJwtClaims {
  sub: string;
  sid: string;
  iss: string;
  aud: string;
  exp: number;
  iat: number;
}

export function getSessionCookieName(config: AppConfig): string {
  return config.isProduction ? SESSION_COOKIE_PROD : SESSION_COOKIE_LOCAL;
}

export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly aiMode: AiRuntimeMode,
    private readonly aiModel: string,
    private readonly onSessionRevoked?: (sessionId: string) => void,
  ) {}

  private signSessionToken(userId: string, sessionId: string, expiresAt: Date): string {
    const expiresInSeconds = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
    return jwt.sign({ sub: userId, sid: sessionId }, this.config.jwtSecret, {
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: expiresInSeconds,
    });
  }

  async registerUser(input: {
    displayName: string;
    email: string;
    password: string;
  }): Promise<{ token: string; session: AuthSessionDto }> {
    const normalizedEmail = normalizeEmail(input.email);
    const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);

    let user;
    try {
      user = await UserModel.create({
        displayName: input.displayName.trim(),
        normalizedEmail,
        passwordHash,
        role: 'user',
      });
    } catch (error) {
      if (getMongoDuplicateKeyErrorCode(error)) {
        throw new AppError({ code: 'EMAIL_TAKEN', statusCode: 409 });
      }
      throw error;
    }

    const expiresAt = new Date(Date.now() + this.config.sessionTtlMs);
    const sessionDoc = await SessionModel.create({
      userId: user._id,
      expiresAt,
      revokedAt: null,
    });

    const token = this.signSessionToken(
      user._id.toHexString(),
      sessionDoc._id.toHexString(),
      expiresAt,
    );
    return {
      token,
      session: {
        user: toPublicUserDto(user),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        sessionExpiresAt: expiresAt.toISOString(),
      },
    };
  }

  async loginUser(input: {
    email: string;
    password: string;
  }): Promise<{ token: string; session: AuthSessionDto }> {
    const normalizedEmail = normalizeEmail(input.email);
    const user = await UserModel.findOne({ normalizedEmail }).select('+passwordHash').exec();
    if (!user) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    let valid = false;
    try {
      valid = await argon2.verify(user.passwordHash, input.password);
    } catch {
      valid = false;
    }

    if (!valid) {
      throw new AppError({ code: 'INVALID_CREDENTIALS', statusCode: 401 });
    }

    const expiresAt = new Date(Date.now() + this.config.sessionTtlMs);
    const sessionDoc = await SessionModel.create({
      userId: user._id,
      expiresAt,
      revokedAt: null,
    });

    const token = this.signSessionToken(
      user._id.toHexString(),
      sessionDoc._id.toHexString(),
      expiresAt,
    );
    return {
      token,
      session: {
        user: toPublicUserDto(user),
        aiMode: this.aiMode,
        aiModel: this.aiModel,
        sessionExpiresAt: expiresAt.toISOString(),
      },
    };
  }

  async verifyToken(token: string): Promise<AuthenticatedPrincipal> {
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
      typeof decoded.sub !== 'string' ||
      typeof decoded.sid !== 'string' ||
      !Types.ObjectId.isValid(decoded.sub) ||
      !Types.ObjectId.isValid(decoded.sid)
    ) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    return this.verifySession(decoded.sub, decoded.sid);
  }

  async verifySession(userId: string, sessionId: string): Promise<AuthenticatedPrincipal> {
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

    const userDoc = await UserModel.findById(sessionDoc.userId).lean().exec();
    if (!userDoc) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }

    return {
      userId: userDoc._id.toHexString(),
      sessionId: sessionDoc._id.toHexString(),
      sessionExpiresAt: sessionDoc.expiresAt,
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
    try {
      const decoded = jwt.verify(token, this.config.jwtSecret, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        ignoreExpiration: true,
      }) as Partial<SessionJwtClaims>;
      if (typeof decoded.sid === 'string' && Types.ObjectId.isValid(decoded.sid)) {
        await this.revokeSession(decoded.sid);
      }
    } catch {
      // Logout must stay idempotent even when given an invalid cookie.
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
        preferences: principal.preferences,
        createdAt: principal.createdAt.toISOString(),
      },
      aiMode: this.aiMode,
      aiModel: this.aiModel,
      sessionExpiresAt: principal.sessionExpiresAt.toISOString(),
    };
  }
}
