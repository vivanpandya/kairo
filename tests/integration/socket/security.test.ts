import http from 'node:http';
import crypto from 'node:crypto';
import request from 'supertest';
import { Server } from 'socket.io';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClientToServerEvents, ServerToClientEvents } from '@kairo/shared';
import { createApp } from '../../../backend/src/app.js';
import { loadConfig } from '../../../backend/src/config/env.js';
import { createLogger } from '../../../backend/src/config/logger.js';
import { connectMongo, disconnectMongo } from '../../../backend/src/config/mongo.js';
import { connectRedis, type RedisStore } from '../../../backend/src/config/redis.js';
import { ConversationModel } from '../../../backend/src/models/Conversation.js';
import { SessionModel } from '../../../backend/src/models/Session.js';
import { TurnModel } from '../../../backend/src/models/Turn.js';
import { UserModel } from '../../../backend/src/models/User.js';
import { AnalyticsService } from '../../../backend/src/services/analyticsService.js';
import { DeterministicTestProvider } from '../../../backend/src/services/ai/testProvider.js';
import { AuditService } from '../../../backend/src/services/auditService.js';
import { AuthService } from '../../../backend/src/services/authService.js';
import { ChatService } from '../../../backend/src/services/chatService.js';
import { ConversationService } from '../../../backend/src/services/conversationService.js';
import { InMemoryMailAdapter, MailService } from '../../../backend/src/services/mailService.js';
import { RateLimitService } from '../../../backend/src/services/rateLimitService.js';
import {
  createSocketEventBus,
  disconnectSessionSockets,
  registerChatHandlers,
  type KairoSocketServer,
} from '../../../backend/src/sockets/registerChatHandlers.js';

const ORIGIN = 'http://127.0.0.1:3100';
const CLIENT_HEADER = 'web';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

function getCookie(res: request.Response): string {
  const cookies = res.headers['set-cookie'];
  const first = Array.isArray(cookies) ? cookies[0] : cookies;
  return String(first).split(';', 1)[0]!;
}

function connectSocket(baseUrl: string, ticket: string): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const client: TestClient = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: ORIGIN },
      auth: { ticket },
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.disconnect();
      reject(err);
    });
  });
}

describe('Socket.IO security integration', () => {
  let redis: RedisStore;
  let server: http.Server;
  let io: KairoSocketServer;
  let mailAdapter: InMemoryMailAdapter;
  let baseUrl = '';

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '4103',
      APP_ORIGIN: ORIGIN,
      MONGODB_URI: process.env.MONGODB_URI,
      REDIS_URL: process.env.REDIS_URL,
      REDIS_PREFIX: 'kairo:test:sec-ws',
      JWT_SECRET: process.env.JWT_SECRET,
      AUTH_FLOW: 'local-demo',
      SESSION_IDLE_MINUTES: '30',
      AI_PROVIDER: 'test',
      AUTH_IP_LIMIT_MAX: '100',
      AUTH_ACCOUNT_LIMIT_MAX: '100',
      LOG_LEVEL: 'silent',
    });
    const logger = createLogger('silent');
    await connectMongo(config.mongodbUri, logger);
    await Promise.all([
      UserModel.createIndexes(),
      SessionModel.createIndexes(),
      ConversationModel.createIndexes(),
      TurnModel.createIndexes(),
    ]);
    redis = await connectRedis(config.redisUrl, config.redisPrefix, logger);
    mailAdapter = new InMemoryMailAdapter();
    const mailService = new MailService(config, mailAdapter);
    const auditService = new AuditService(logger);

    server = http.createServer();
    io = new Server({ cors: { origin: config.allowedOrigins, credentials: true } });
    const eventBus = createSocketEventBus(io);
    const rateLimitService = new RateLimitService(redis, config);
    const authService = new AuthService(
      config,
      'test',
      'kairo-test-deterministic',
      (sid) => disconnectSessionSockets(io, sid),
      (uid) => io.in(`user:${uid}`).disconnectSockets(true),
      { rateLimitService, mailService, auditService },
    );
    const chatService = new ChatService(
      config,
      new DeterministicTestProvider(),
      rateLimitService,
      logger,
      eventBus,
    );
    const conversationService = new ConversationService({
      emitConversationChanged: (u, e) => eventBus.emitConversationChanged(u, e),
      abortActiveConversationTurn: (cid) => chatService.abortActiveConversationTurn(cid),
    });
    const analyticsService = new AnalyticsService(rateLimitService);

    registerChatHandlers({ io, config, logger, authService, chatService, rateLimitService });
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
    server.on('request', app);
    io.attach(server);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  beforeEach(async () => {
    mailAdapter.clear();
    await Promise.all([
      UserModel.deleteMany({}),
      SessionModel.deleteMany({}),
      ConversationModel.deleteMany({}),
      TurnModel.deleteMany({}),
    ]);
    const keys = await redis.client.keys('kairo:test:sec-ws:*');
    if (keys.length > 0) await redis.client.del(keys);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.close();
    await disconnectMongo(createLogger('silent'));
  });

  async function register(email: string, password = 'socket security passphrase 1') {
    const res = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ displayName: 'Socket User', email, password });
    expect(res.status).toBe(201);
    return { cookie: getCookie(res), userId: res.body.data.user.id as string };
  }

  async function getTicket(cookie: string): Promise<string> {
    const res = await request(baseUrl)
      .post('/api/v1/auth/socket-ticket')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    return res.body.data.ticket as string;
  }

  it('disconnects active sockets when password reset bumps credentialVersion', async () => {
    const email = 'ws-reset@example.com';
    const { cookie } = await register(email);
    const socket = await connectSocket(baseUrl, await getTicket(cookie));

    const disconnected = new Promise<void>((resolve) => {
      socket.once('disconnect', () => resolve());
    });

    await request(baseUrl)
      .post('/api/v1/auth/forgot-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email });
    const resetUrl = mailAdapter.findLatestFor(email, 'password-reset')?.actionUrl;
    const token = new URLSearchParams(new URL(resetUrl!).hash.replace(/^#/, '')).get('token')!;

    const resetRes = await request(baseUrl)
      .post('/api/v1/auth/reset-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token, password: 'new socket security passphrase 2' });
    expect(resetRes.status).toBe(204);

    await disconnected;
    expect(socket.connected).toBe(false);
  });

  it('rejects oversized chat:stop payloads with 413 and enforces idle-expired handshake rejection', async () => {
    const { cookie } = await register('ws-limits@example.com');
    const socket = await connectSocket(baseUrl, await getTicket(cookie));

    const ack = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
      socket.emit('chat:stop', { conversationId: 'x'.repeat(70 * 1024), turnId: 't1' }, (res) =>
        resolve(res),
      );
    });
    expect(ack.ok).toBe(false);
    expect(ack.error?.code).toBe('PAYLOAD_TOO_LARGE');
    socket.disconnect();

    // Expire session idle window, issue ticket before expiry simulation, and verify handshake fails.
    const staleTicket = await getTicket(cookie);
    await SessionModel.updateMany(
      {},
      { $set: { lastActiveAt: new Date(Date.now() - 40 * 60_000) } },
    );
    await expect(connectSocket(baseUrl, staleTicket)).rejects.toThrow();
  });

  it('enforces 30-per-minute socket ticket rate limit and owner isolation on chat:send', async () => {
    const alice = await register('ws-alice@example.com');
    const bob = await register('ws-bob@example.com');

    // Bob creates a private conversation.
    const bobConv = await request(baseUrl)
      .post('/api/v1/conversations')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', bob.cookie)
      .send({ clientCreateId: crypto.randomUUID(), mode: 'professional', title: 'Bob Private' });
    expect(bobConv.status).toBe(201);

    const aliceSocket = await connectSocket(baseUrl, await getTicket(alice.cookie));
    const sendAck = await new Promise<{ ok: boolean; error?: { code: string } }>((resolve) => {
      aliceSocket.emit(
        'chat:send',
        {
          conversationId: bobConv.body.data.id as string,
          requestId: crypto.randomUUID(),
          text: 'Trying to access Bob conversation',
        },
        (res) => resolve(res),
      );
    });
    expect(sendAck.ok).toBe(false);
    expect(sendAck.error?.code).toBe('NOT_FOUND');
    aliceSocket.disconnect();

    // Already issued 1 ticket for Alice; next 29 succeed, 31st returns 429.
    for (let i = 0; i < 29; i += 1) {
      await getTicket(alice.cookie);
    }
    const overLimit = await request(baseUrl)
      .post('/api/v1/auth/socket-ticket')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', alice.cookie);
    expect(overLimit.status).toBe(429);
    expect(overLimit.body.error.code).toBe('RATE_LIMITED');
  });
});
