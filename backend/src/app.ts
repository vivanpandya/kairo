import {
  LIMITS,
  REQUEST_ID_HEADER,
  adminAnalyticsQuerySchema,
  createConversationSchema,
  listConversationsQuerySchema,
  listTurnsQuerySchema,
  loginRequestSchema,
  preferencesPatchSchema,
  ratingBodySchema,
  registerRequestSchema,
  renameConversationSchema,
  sendTurnBodySchema,
  type ApiDataEnvelope,
  type SocketTicketDto,
} from '@kairo/shared';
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
import { requireAdmin } from './middleware/requireAdmin.js';
import { parseWithSchema, validateBody } from './middleware/validate.js';
import type { AnalyticsService } from './services/analyticsService.js';
import { getSessionCookieName, type AuthService } from './services/authService.js';
import type { ChatService } from './services/chatService.js';
import type { ConversationService } from './services/conversationService.js';
import type { RateLimitService } from './services/rateLimitService.js';
import { AppError } from './utils/AppError.js';
import { sanitizeUrlForLogs } from './utils/redaction.js';

export interface AppDependencies {
  config: AppConfig;
  logger: AppLogger;
  redis: RedisStore;
  authService: AuthService;
  conversationService: ConversationService;
  chatService: ChatService;
  analyticsService: AnalyticsService;
  rateLimitService: RateLimitService;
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
  } = deps;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);

  const allowedOrigins = new Set(config.allowedOrigins);
  const cookieName = getSessionCookieName(config);
  const authenticate = createAuthenticateMiddleware(authService, config);
  const csrfGuard = createCsrfGuard(config);

  app.use((req, res, next) => {
    const incoming = req.get(REQUEST_ID_HEADER);
    req.traceId =
      incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader(REQUEST_ID_HEADER, req.traceId);
    res.setHeader('Cache-Control', 'no-store, private');
    const started = Date.now();
    res.on('finish', () => {
      if (req.path === '/api/v1/health/live') return;
      logger.info(
        {
          traceId: req.traceId,
          method: req.method,
          path: sanitizeUrlForLogs(req.originalUrl),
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
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.has(normalized)) {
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
      dependencies: {
        mongo: mongoOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
      },
    });
  });

  // CSRF check applies to all unsafe routes, including login and logout.
  api.use(csrfGuard);

  // Auth routes
  api.post('/auth/register', validateBody(registerRequestSchema), async (req, res) => {
    const body = req.body as { displayName: string; email: string; password: string };
    await rateLimitService.checkAuthLimit(req.ip ?? 'unknown', body.email);
    const { token, session } = await authService.registerUser(body);
    res.cookie(cookieName, token, buildCookieOptions(config, new Date(session.sessionExpiresAt)));
    sendData(res, 201, session);
  });

  api.post('/auth/login', validateBody(loginRequestSchema), async (req, res) => {
    const body = req.body as { email: string; password: string };
    await rateLimitService.checkAuthLimit(req.ip ?? 'unknown', body.email);
    const { token, session } = await authService.loginUser(body);
    res.cookie(cookieName, token, buildCookieOptions(config, new Date(session.sessionExpiresAt)));
    sendData(res, 200, session);
  });

  api.post('/auth/logout', async (req, res) => {
    const token = req.cookies?.[cookieName] as string | undefined;
    await authService.revokeSessionByToken(token);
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

  // Admin analytics (server-verified role checked BEFORE cache lookup)
  api.get('/admin/analytics', authenticate, requireAdmin, async (req, res) => {
    const query = parseWithSchema(adminAnalyticsQuerySchema, req.query);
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
