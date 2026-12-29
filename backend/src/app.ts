import {
  LIMITS,
  REQUEST_ID_HEADER,
  adminAnalyticsQuerySchema,
  changePasswordRequestSchema,
  createConversationSchema,
  emailOnlyRequestSchema,
  handleSchema,
  listConversationsQuerySchema,
  listTurnsQuerySchema,
  loginRequestSchema,
  passkeyLoginVerifySchema,
  passkeyRegistrationOptionsSchema,
  passkeyRegistrationVerifySchema,
  preferencesPatchSchema,
  ratingBodySchema,
  recoveryCodeVerifySchema,
  registerRequestSchema,
  renameConversationSchema,
  resetPasswordRequestSchema,
  sendTurnBodySchema,
  verifiedRegisterRequestSchema,
  verifyEmailRequestSchema,
  type ApiDataEnvelope,
  type GenericMessageDto,
  type SocketTicketDto,
} from '@kairo/shared';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type CookieOptions, type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import crypto from 'node:crypto';
import type { AppConfig } from './config/env.js';
import type { AppLogger } from './config/logger.js';
import { checkMongoReady } from './config/mongo.js';
import type { RedisStore } from './config/redis.js';
import { createAuthenticateMiddleware } from './middleware/authenticate.js';
import { createCsrfGuard } from './middleware/csrfGuard.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createRequireAdmin } from './middleware/requireAdmin.js';
import { parseWithSchema, validateBody } from './middleware/validate.js';
import type { AnalyticsService } from './services/analyticsService.js';
import type { AuditService } from './services/auditService.js';
import { getSessionCookieName, type AuthService } from './services/authService.js';
import type { ChatService } from './services/chatService.js';
import type { ConversationService } from './services/conversationService.js';
import type { RateLimitService } from './services/rateLimitService.js';
import { AppError } from './utils/AppError.js';

export interface AppDependencies {
  config: AppConfig;
  logger: AppLogger;
  redis: RedisStore;
  authService: AuthService;
  conversationService: ConversationService;
  chatService: ChatService;
  analyticsService: AnalyticsService;
  rateLimitService: RateLimitService;
  auditService?: AuditService;
}

function buildCookieOptions(config: AppConfig, expiresAt?: Date): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
    ...(expiresAt ? { expires: expiresAt } : {}),
  };
}

function sendData<T>(res: Response, statusCode: number, data: T): void {
  const payload: ApiDataEnvelope<T> = { data };
  res.status(statusCode).json(payload);
}

const NEUTRAL_REGISTER_MESSAGE =
  'If that email can be registered, we have sent a confirmation link.';
const NEUTRAL_RESET_MESSAGE =
  'If an eligible account matches that email, we have sent a password reset link.';

export function createApp(deps: AppDependencies): Express {
  const {
    config,
    logger,
    redis,
    authService,
    conversationService,
    chatService,
    analyticsService,
    rateLimitService,
    auditService,
  } = deps;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);

  const allowedOrigins = new Set(config.allowedOrigins);
  const cookieName = getSessionCookieName(config);
  const authenticate = createAuthenticateMiddleware(authService, config);
  const requireAdmin = createRequireAdmin(config.isProduction);
  const csrfGuard = createCsrfGuard(config);

  app.use((req, res, next) => {
    req.traceId = crypto.randomUUID();
    res.setHeader(REQUEST_ID_HEADER, req.traceId);
    res.setHeader('Cache-Control', 'no-store, private');
    const started = Date.now();
    res.on('finish', () => {
      if (req.path === '/api/v1/health/live') return;
      logger.info(
        {
          traceId: req.traceId,
          method: req.method,
          path: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
          statusCode: res.statusCode,
          durationMs: Date.now() - started,
        },
        'HTTP request completed',
      );
    });
    next();
  });

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-Kairo-Client', 'X-Request-Id'],
      exposedHeaders: ['X-Request-Id', 'Retry-After'],
    }),
  );

  // Check request provenance and media type before parsing untrusted bodies.
  app.use('/api/v1', csrfGuard);
  app.use(cookieParser());
  app.use(
    express.json({
      limit: LIMITS.HTTP_BODY_MAX_BYTES,
      strict: true,
    }),
  );

  const api = express.Router();

  // Health endpoints (no auth, no Gemini call)
  api.get('/health/live', (_req, res) => {
    sendData(res, 200, { status: 'ok' });
  });

  api.get('/health/ready', async (_req, res) => {
    const [mongoOk, redisOk] = await Promise.all([checkMongoReady(2000), redis.ping(2000)]);
    const ready = mongoOk && redisOk;
    sendData(res, ready ? 200 : 503, {
      status: ready ? 'ready' : 'degraded',
      ...(!config.isProduction && {
        dependencies: {
          mongo: mongoOk ? 'up' : 'down',
          redis: redisOk ? 'up' : 'down',
        },
      }),
    });
  });

  // Public non-secret auth mode so registration UI matches backend policy.
  api.get('/auth/config', (_req, res) => {
    sendData(res, 200, { authFlow: config.authFlow });
  });

  // Registration (verified 202 in production/verified mode; direct 201 only in local-demo)
  api.post('/auth/register', async (req, res) => {
    if (config.authFlow === 'verified') {
      const body = parseWithSchema(verifiedRegisterRequestSchema, req.body ?? {});
      await rateLimitService.checkActionLimit('register', req.ip ?? 'unknown', body.email);
      await authService.requestVerifiedRegistration(body);
      const payload: GenericMessageDto = { message: NEUTRAL_REGISTER_MESSAGE };
      sendData(res, 202, payload);
      return;
    }

    const body = parseWithSchema(registerRequestSchema, req.body ?? {});
    await rateLimitService.checkAuthLimit(req.ip ?? 'unknown', body.email);
    const { token, session } = await authService.registerUser({
      ...body,
      userAgent: req.get('user-agent'),
    });
    res.cookie(cookieName, token, buildCookieOptions(config, new Date(session.sessionExpiresAt)));
    sendData(res, 201, session);
  });

  api.post('/auth/resend-verification', validateBody(emailOnlyRequestSchema), async (req, res) => {
    const body = req.body as { email: string };
    await rateLimitService.checkActionLimit('verify', req.ip ?? 'unknown', body.email, 5, 900);
    await authService.resendVerification(body.email);
    const payload: GenericMessageDto = { message: NEUTRAL_REGISTER_MESSAGE };
    sendData(res, 202, payload);
  });

  api.post('/auth/verify-email', validateBody(verifyEmailRequestSchema), async (req, res) => {
    const body = req.body as { token: string; password: string };
    await rateLimitService.checkActionLimit('verify', req.ip ?? 'unknown');
    await authService.verifyEmailAndSetPassword(body);
    res.status(204).end();
  });

  api.post('/auth/forgot-password', validateBody(emailOnlyRequestSchema), async (req, res) => {
    const body = req.body as { email: string };
    await rateLimitService.checkActionLimit('forgot', req.ip ?? 'unknown', body.email, 5, 900);
    await authService.requestPasswordReset(body.email);
    const payload: GenericMessageDto = { message: NEUTRAL_RESET_MESSAGE };
    sendData(res, 202, payload);
  });

  api.post('/auth/reset-password', validateBody(resetPasswordRequestSchema), async (req, res) => {
    const body = req.body as { token: string; password: string };
    await rateLimitService.checkActionLimit('reset', req.ip ?? 'unknown');
    await authService.resetPasswordWithToken(body);
    res.status(204).end();
  });

  api.post('/auth/login', validateBody(loginRequestSchema), async (req, res) => {
    const body = req.body as { email: string; password: string };
    await rateLimitService.checkAuthLimit(req.ip ?? 'unknown', body.email);
    const result = await authService.loginUser({
      ...body,
      userAgent: req.get('user-agent'),
    });
    if (result.kind === 'mfa_challenge') {
      sendData(res, 202, result.challenge);
      return;
    }
    res.cookie(
      cookieName,
      result.token,
      buildCookieOptions(config, new Date(result.session.sessionExpiresAt)),
    );
    sendData(res, 200, result.session);
  });

  api.post('/auth/passkey/verify', validateBody(passkeyLoginVerifySchema), async (req, res) => {
    const body = req.body as { challengeId: string; response: Record<string, unknown> };
    await rateLimitService.checkActionLimit('mfa', req.ip ?? 'unknown');
    const result = await authService.verifyLoginPasskey({
      challengeId: body.challengeId,
      response: body.response as unknown as AuthenticationResponseJSON,
      userAgent: req.get('user-agent'),
    });
    res.cookie(
      cookieName,
      result.token,
      buildCookieOptions(config, new Date(result.session.sessionExpiresAt)),
    );
    sendData(res, 200, result.session);
  });

  api.post('/auth/recovery-code', validateBody(recoveryCodeVerifySchema), async (req, res) => {
    const body = req.body as { challengeId: string; code: string };
    await rateLimitService.checkActionLimit('recovery', req.ip ?? 'unknown', undefined, 6, 900);
    const result = await authService.redeemRecoveryCode({
      challengeId: body.challengeId,
      code: body.code,
      userAgent: req.get('user-agent'),
    });
    res.cookie(
      cookieName,
      result.token,
      buildCookieOptions(config, new Date(result.session.sessionExpiresAt)),
    );
    sendData(res, 200, result.session);
  });

  api.post('/auth/logout', async (req, res) => {
    const token = req.cookies?.[cookieName] as string | undefined;
    await authService.revokeSessionByToken(token);
    res.clearCookie(cookieName, buildCookieOptions(config));
    res.status(204).end();
  });

  api.post('/auth/logout-all', authenticate, async (req, res) => {
    if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    await authService.revokeAllSessions(req.auth.userId);
    res.clearCookie(cookieName, buildCookieOptions(config));
    res.status(204).end();
  });

  api.get('/auth/me', authenticate, (req, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    sendData(res, 200, authService.toSessionDto(req.auth));
  });

  api.post('/auth/socket-ticket', authenticate, async (req, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const { ticket, expiresAt } = await rateLimitService.issueSocketTicket(
      {
        userId: req.auth.userId,
        sessionId: req.auth.sessionId,
      },
      LIMITS.SOCKET_TICKET_TTL_SECONDS,
    );
    const payload: SocketTicketDto = { ticket, expiresAt: expiresAt.toISOString() };
    sendData(res, 200, payload);
  });

  // Deliberate session continuation (extends idle expiry within absolute lifetime).
  api.post('/me/session/continue', authenticate, (req, res) => {
    if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    sendData(res, 200, authService.toSessionDto(req.auth));
  });

  // Active sessions management
  api.get('/me/sessions', authenticate, async (req, res) => {
    if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    const items = await authService.listUserSessions(req.auth.userId, req.auth.sessionId);
    sendData(res, 200, { items });
  });

  api.delete(
    '/me/sessions/:handle',
    authenticate,
    async (req: Request<{ handle: string }>, res) => {
      if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      const handle = parseWithSchema(handleSchema, req.params.handle);
      await authService.revokeSessionByHandle(req.auth.userId, handle);
      if (handle === req.auth.sessionHandle) {
        res.clearCookie(cookieName, buildCookieOptions(config));
      }
      res.status(204).end();
    },
  );

  // Change password (requires recent auth + MFA if enabled)
  api.post(
    '/me/change-password',
    authenticate,
    validateBody(changePasswordRequestSchema),
    async (req, res) => {
      if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      const body = req.body as { currentPassword: string; newPassword: string };
      await rateLimitService.checkActionLimit('reset', req.ip ?? 'unknown', req.auth.userId);
      await authService.changePassword({
        principal: req.auth,
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
      });
      res.clearCookie(cookieName, buildCookieOptions(config));
      res.status(204).end();
    },
  );

  // Passkey management
  api.get('/me/passkeys', authenticate, async (req, res) => {
    if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    const items = await authService.listPasskeys(req.auth.userId);
    sendData(res, 200, { items });
  });

  api.post(
    '/me/passkeys/options',
    authenticate,
    validateBody(passkeyRegistrationOptionsSchema),
    async (req, res) => {
      if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      const body = req.body as { label: string };
      const opts = await authService.createPasskeyRegistrationOptions(req.auth, body.label);
      sendData(res, 200, opts);
    },
  );

  api.post(
    '/me/passkeys/verify',
    authenticate,
    validateBody(passkeyRegistrationVerifySchema),
    async (req, res) => {
      if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      const body = req.body as {
        challengeId: string;
        label: string;
        response: Record<string, unknown>;
      };
      const passkey = await authService.verifyPasskeyRegistration({
        principal: req.auth,
        challengeId: body.challengeId,
        label: body.label,
        response: body.response as unknown as RegistrationResponseJSON,
      });
      sendData(res, 201, passkey);
    },
  );

  api.delete(
    '/me/passkeys/:handle',
    authenticate,
    async (req: Request<{ handle: string }>, res) => {
      if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      const handle = parseWithSchema(handleSchema, req.params.handle);
      await authService.removePasskey(req.auth, handle);
      res.status(204).end();
    },
  );

  // Recovery codes (requires recent MFA)
  api.post('/me/recovery-codes', authenticate, async (req, res) => {
    if (!req.auth) throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    const result = await authService.regenerateRecoveryCodes(req.auth);
    sendData(res, 200, result);
  });

  // Preferences
  api.patch(
    '/me/preferences',
    authenticate,
    validateBody(preferencesPatchSchema),
    async (req, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const user = await authService.updatePreferences(req.auth.userId, req.body);
      sendData(res, 200, { preferences: user.preferences });
    },
  );

  // Conversations
  api.post(
    '/conversations',
    authenticate,
    validateBody(createConversationSchema),
    async (req, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const result = await conversationService.createOrGetConversation({
        userId: req.auth.userId,
        clientCreateId: req.body.clientCreateId,
        mode: req.body.mode,
        title: req.body.title,
      });
      sendData(res, result.created ? 201 : 200, result.conversation);
    },
  );

  api.get('/conversations', authenticate, async (req, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const query = parseWithSchema(listConversationsQuerySchema, req.query);
    const result = await conversationService.listUserConversations({
      userId: req.auth.userId,
      cursor: query.cursor,
      limit: query.limit,
      q: query.q,
    });
    sendData(res, 200, result);
  });

  api.get('/conversations/:id', authenticate, async (req: Request<{ id: string }>, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const conversation = await conversationService.getOwnedConversation(
      req.auth.userId,
      req.params.id,
    );
    sendData(res, 200, conversation);
  });

  api.patch(
    '/conversations/:id',
    authenticate,
    validateBody(renameConversationSchema),
    async (req: Request<{ id: string }>, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const conversation = await conversationService.renameConversation(
        req.auth.userId,
        req.params.id,
        req.body.title,
      );
      sendData(res, 200, conversation);
    },
  );

  api.delete('/conversations/:id', authenticate, async (req: Request<{ id: string }>, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    await conversationService.deleteConversation(req.auth.userId, req.params.id);
    res.status(204).end();
  });

  // Turns
  api.get('/conversations/:id/turns', authenticate, async (req: Request<{ id: string }>, res) => {
    if (!req.auth) {
      throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
    }
    const query = parseWithSchema(listTurnsQuerySchema, req.query);
    const result = await chatService.listConversationTurns({
      userId: req.auth.userId,
      conversationId: req.params.id,
      before: query.before,
      limit: query.limit,
    });
    sendData(res, 200, result);
  });

  api.post(
    '/conversations/:id/turns',
    authenticate,
    validateBody(sendTurnBodySchema),
    async (req: Request<{ id: string }>, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const result = await chatService.acceptChatTurn({
        userId: req.auth.userId,
        conversationId: req.params.id,
        requestId: req.body.requestId,
        text: req.body.text,
        retryOf: req.body.retryOf,
      });
      sendData(res, result.created ? 202 : 200, result.turn);
    },
  );

  api.get(
    '/conversations/:id/turns/:turnId',
    authenticate,
    async (req: Request<{ id: string; turnId: string }>, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const turn = await chatService.getOwnedTurn(
        req.auth.userId,
        req.params.id,
        req.params.turnId,
      );
      sendData(res, 200, turn);
    },
  );

  api.post(
    '/conversations/:id/turns/:turnId/stop',
    authenticate,
    async (req: Request<{ id: string; turnId: string }>, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const turn = await chatService.stopGeneration({
        userId: req.auth.userId,
        conversationId: req.params.id,
        turnId: req.params.turnId,
      });
      sendData(res, 200, turn);
    },
  );

  api.put(
    '/conversations/:id/turns/:turnId/rating',
    authenticate,
    validateBody(ratingBodySchema),
    async (req: Request<{ id: string; turnId: string }>, res) => {
      if (!req.auth) {
        throw new AppError({ code: 'UNAUTHENTICATED', statusCode: 401 });
      }
      const turn = await chatService.rateTurn({
        userId: req.auth.userId,
        conversationId: req.params.id,
        turnId: req.params.turnId,
        rating: req.body.rating,
      });
      sendData(res, 200, turn);
    },
  );

  // Admin analytics (live role + MFA verified BEFORE cache lookup)
  api.get('/admin/analytics', authenticate, requireAdmin, async (req, res) => {
    const query = parseWithSchema(adminAnalyticsQuerySchema, req.query);
    auditService?.record({
      event: 'admin.analytics_accessed',
      outcome: 'ok',
      traceId: req.traceId,
      actorUserId: req.auth?.userId,
    });
    const analytics = await analyticsService.getAdminAnalytics(query.days);
    sendData(res, 200, analytics);
  });

  app.use('/api/v1', api);

  app.use((_req, _res, next) => {
    next(new AppError({ code: 'NOT_FOUND', statusCode: 404 }));
  });

  app.use(createErrorHandler(logger));

  return app;
}
