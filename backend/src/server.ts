import http from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config/env.js';
import { createLogger } from './config/logger.js';
import { connectMongo, disconnectMongo } from './config/mongo.js';
import { connectRedis } from './config/redis.js';
import { ConversationModel } from './models/Conversation.js';
import { SessionModel } from './models/Session.js';
import { TurnModel } from './models/Turn.js';
import { UserModel } from './models/User.js';
import { AnalyticsService } from './services/analyticsService.js';
import { AuditService } from './services/auditService.js';
import type { AiProvider } from './services/ai/aiProvider.js';
import { DemoProvider } from './services/ai/demoProvider.js';
import { GeminiProvider } from './services/ai/geminiProvider.js';
import { DeterministicTestProvider } from './services/ai/testProvider.js';
import { AuthService } from './services/authService.js';
import { ChatService } from './services/chatService.js';
import { ConversationService } from './services/conversationService.js';
import { MailService, createMailAdapter } from './services/mailService.js';
import { RateLimitService } from './services/rateLimitService.js';
import {
  createSocketEventBus,
  disconnectSessionSockets,
  registerChatHandlers,
  type KairoSocketServer,
} from './sockets/registerChatHandlers.js';
import { MaintenanceWorker } from './workers/maintenanceWorker.js';

function createAiProvider(config: AppConfig): AiProvider {
  switch (config.aiProvider) {
    case 'gemini':
      return new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel });
    case 'test':
      return new DeterministicTestProvider();
    case 'demo':
    default:
      return new DemoProvider();
  }
}

async function ensureIndexes(): Promise<void> {
  await Promise.all([
    UserModel.createIndexes(),
    SessionModel.createIndexes(),
    ConversationModel.createIndexes(),
    TurnModel.createIndexes(),
  ]);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  await connectMongo(config.mongodbUri, logger);
  await ensureIndexes();
  const redis = await connectRedis(config.redisUrl, config.redisPrefix, logger);
  const aiProvider = createAiProvider(config);

  const server = http.createServer({
    headersTimeout: 15000,
    requestTimeout: 30000,
    maxHeaderSize: 16384,
  });
  const io: KairoSocketServer = new Server({
    cors: {
      origin: config.allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    allowRequest: (req, done) => {
      const origin = req.headers.origin;
      done(null, typeof origin === 'string' && config.allowedOrigins.includes(origin));
    },
    connectTimeout: 10000,
    perMessageDeflate: false,
    maxHttpBufferSize: 64 * 1024,
  });

  const eventBus = createSocketEventBus(io);
  const auditService = new AuditService(logger);
  const mailService = new MailService(config, createMailAdapter(config, logger));
  const rateLimitService = new RateLimitService(redis, config);
  const authService = new AuthService(
    config,
    aiProvider.runtimeMode,
    aiProvider.model,
    (sessionId) => {
      disconnectSessionSockets(io, sessionId);
    },
    (userId) => io.in(`user:${userId}`).disconnectSockets(true),
    { rateLimitService, mailService, auditService },
  );
  const chatService = new ChatService(config, aiProvider, rateLimitService, logger, eventBus);
  const conversationService = new ConversationService({
    emitConversationChanged(userId, event) {
      eventBus.emitConversationChanged(userId, event);
    },
    abortActiveConversationTurn(conversationId) {
      return chatService.abortActiveConversationTurn(conversationId);
    },
  });
  const analyticsService = new AnalyticsService(rateLimitService);

  registerChatHandlers({
    io,
    config,
    authService,
    rateLimitService,
    chatService,
    logger,
  });

  const app = createApp({
    config,
    logger,
    redis,
    authService,
    conversationService,
    chatService,
    analyticsService,
    rateLimitService,
    auditService,
  });

  // Socket.IO captures existing HTTP listeners when attached.
  server.on('request', app);
  io.attach(server);

  const maintenanceWorker = new MaintenanceWorker({
    intervalMs: config.maintenanceIntervalMs,
    graceMs: config.maintenanceGraceMs,
    emptyConversationTtlMs: config.emptyConversationTtlMs,
    logger,
  });

  await new Promise<void>((resolve) => {
    server.listen(config.port, '0.0.0.0', () => {
      logger.info(
        {
          port: config.port,
          env: config.nodeEnv,
          aiMode: aiProvider.runtimeMode,
          aiModel: aiProvider.model,
        },
        'Kairo API server listening',
      );
      resolve();
    });
  });

  maintenanceWorker.start();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown started');
    maintenanceWorker.stop();

    const forceTimer = setTimeout(() => {
      logger.error('Forced shutdown after grace period');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    try {
      await chatService.abortAllActive();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await redis.close();
      await disconnectMongo(logger);
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      logger.error({ errorType: typeof err }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(
    'Failed to start Kairo API server. Check configuration and service availability.',
    typeof err,
  );
  process.exit(1);
});
