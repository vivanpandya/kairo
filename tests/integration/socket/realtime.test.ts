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
import { AuthService } from '../../../backend/src/services/authService.js';
import { ChatService } from '../../../backend/src/services/chatService.js';
import { ConversationService } from '../../../backend/src/services/conversationService.js';
import { RateLimitService } from '../../../backend/src/services/rateLimitService.js';
import {
  createSocketEventBus,
  disconnectSessionSockets,
  registerChatHandlers,
  type KairoSocketServer,
} from '../../../backend/src/sockets/registerChatHandlers.js';

const ORIGIN = 'http://127.0.0.1:3100';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

function connectSocket(
  baseUrl: string,
  ticket: string,
  origin: string | null = ORIGIN,
): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const client: TestClient = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: origin ? { Origin: origin } : {},
      auth: { ticket },
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.disconnect();
      reject(err);
    });
  });
}

describe('Socket.IO realtime integration', () => {
  let redis: RedisStore;
  let server: http.Server;
  let io: KairoSocketServer;
  let chatService: ChatService;
  let baseUrl = '';

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '4101',
      APP_ORIGIN: ORIGIN,
      MONGODB_URI: process.env.MONGODB_URI,
      REDIS_URL: process.env.REDIS_URL,
      REDIS_PREFIX: 'kairo:test:ws',
      JWT_SECRET: process.env.JWT_SECRET,
      AI_PROVIDER: 'test',
      AI_USER_RPM: '30',
      AI_PROJECT_RPM: '60',
      AI_PROJECT_DAILY_CAP: '200',
      AI_MAX_CONCURRENT: '4',
      AUTH_IP_LIMIT_MAX: '50',
      AUTH_ACCOUNT_LIMIT_MAX: '50',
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

    server = http.createServer();
    io = new Server({ cors: { origin: config.allowedOrigins, credentials: true } });
    const eventBus = createSocketEventBus(io);
    const rateLimitService = new RateLimitService(redis, config);
    const authService = new AuthService(
      config,
      'test',
      'kairo-test-deterministic',
      (sid) => disconnectSessionSockets(io, sid),
      (userId) => io.in(`user:${userId}`).disconnectSockets(true),
    );
    chatService = new ChatService(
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
    registerChatHandlers({ io, config, authService, rateLimitService, chatService, logger });
    server.on(
      'request',
      createApp({
        config,
        logger,
        redis,
        authService,
        conversationService,
        chatService,
        analyticsService,
        rateLimitService,
      }),
    );

    io.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await chatService.abortAllActive();
    await Promise.all([
      TurnModel.deleteMany({}),
      ConversationModel.deleteMany({}),
      SessionModel.deleteMany({}),
      UserModel.deleteMany({}),
    ]);
    const keys = await redis.client.keys(`${redis.prefix}:*`);
    if (keys.length > 0) await redis.client.del(keys);
  });

  afterAll(async () => {
    await chatService.abortAllActive();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.close();
    await disconnectMongo(createLogger('silent'));
  });

  it('disconnects every device and invalidates outstanding tickets on account-wide logout', async () => {
    const headers = { Origin: ORIGIN, 'X-Kairo-Client': 'web' };
    const me = request.agent(baseUrl);
    const laptop = request.agent(baseUrl);
    const credentials = {
      email: 'two-devices@example.com',
      password: 'test account for two devices',
    };
    await me
      .post('/api/v1/auth/register')
      .set(headers)
      .send({ ...credentials, displayName: 'Two devices' })
      .expect(201);
    await laptop.post('/api/v1/auth/login').set(headers).send(credentials).expect(200);
    const ticket = async (client: typeof me) => {
      const result = await client.post('/api/v1/auth/socket-ticket').set(headers).expect(200);
      return result.body.data.ticket as string;
    };
    const one = await connectSocket(baseUrl, await ticket(me));
    const two = await connectSocket(baseUrl, await ticket(laptop));
    try {
      const pending = await ticket(laptop);
      const done = [one, two].map(
        (client) => new Promise<string>((resolve) => client.once('disconnect', resolve)),
      );
      await me.post('/api/v1/auth/logout-all').set(headers).expect(204);
      expect(await Promise.all(done)).toEqual(['io server disconnect', 'io server disconnect']);
      await expect(connectSocket(baseUrl, pending)).rejects.toThrow();
    } finally {
      one.disconnect();
      two.disconnect();
    }
  });

  it('rejects invalid and reused tickets, streams ordered deltas to owner only, and stops cleanly', async () => {
    await expect(connectSocket(baseUrl, 'invalid-ticket-value')).rejects.toThrow();

    const alice = request.agent(baseUrl);
    const bob = request.agent(baseUrl);
    await alice
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', 'web')
      .send({
        displayName: 'Alice',
        email: 'alice-ws@example.com',
        password: 'password-alice-1234',
      });
    await bob
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', 'web')
      .send({ displayName: 'Bob', email: 'bob-ws@example.com', password: 'password-bob-12345' });

    const aliceTicketRes = await alice
      .post('/api/v1/auth/socket-ticket')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', 'web');
    const aliceTicket = aliceTicketRes.body.data.ticket as string;
    await expect(connectSocket(baseUrl, aliceTicket, null)).rejects.toThrow('FORBIDDEN_ORIGIN');
    await expect(connectSocket(baseUrl, aliceTicket, 'https://other.example')).rejects.toThrow(
      'FORBIDDEN_ORIGIN',
    );

    const aliceSocket = await connectSocket(baseUrl, aliceTicket);
    // Reusing the same single-use ticket must fail.
    await expect(connectSocket(baseUrl, aliceTicket)).rejects.toThrow();

    const bobTicketRes = await bob
      .post('/api/v1/auth/socket-ticket')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', 'web');
    const bobSocket = await connectSocket(baseUrl, bobTicketRes.body.data.ticket as string);

    let bobLeaked = false;
    bobSocket.on('turn:started', () => {
      bobLeaked = true;
    });
    bobSocket.on('turn:delta', () => {
      bobLeaked = true;
    });
    bobSocket.on('turn:finished', () => {
      bobLeaked = true;
    });

    const convRes = await alice
      .post('/api/v1/conversations')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', 'web')
      .send({ clientCreateId: crypto.randomUUID(), mode: 'casual' });
    const convId = convRes.body.data.id as string;

    const seqs: number[] = [];
    const finishedPromise = new Promise<{ status: string; assistantText: string }>((resolve) => {
      aliceSocket.on('turn:delta', (ev) => seqs.push(ev.seq));
      aliceSocket.once('turn:finished', (ev) =>
        resolve({ status: ev.status, assistantText: ev.turn.assistantText }),
      );
    });

    const ack = await aliceSocket.timeout(5000).emitWithAck('chat:send', {
      conversationId: convId,
      requestId: crypto.randomUUID(),
      text: 'Hello socket stream',
    });
    expect(ack.ok).toBe(true);

    const done = await finishedPromise;
    expect(done.status).toBe('completed');
    expect(done.assistantText).toContain('deterministic reply');
    expect(seqs.length).toBeGreaterThan(0);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(bobLeaked).toBe(false);

    // Stop mid-stream test
    const stopAck = await aliceSocket.timeout(5000).emitWithAck('chat:send', {
      conversationId: convId,
      requestId: crypto.randomUUID(),
      text: '[test:slow] stream',
    });
    expect(stopAck.ok).toBe(true);
    if (stopAck.ok) {
      const stopRes = await aliceSocket.timeout(5000).emitWithAck('chat:stop', {
        conversationId: convId,
        turnId: stopAck.data.id,
      });
      expect(stopRes.ok).toBe(true);
      if (stopRes.ok) {
        expect(stopRes.data.status).toBe('cancelled');
      }
    }

    // Logging out disconnects Alice's socket automatically.
    const disconnected = new Promise<void>((resolve) => {
      aliceSocket.once('disconnect', () => resolve());
    });
    await alice.post('/api/v1/auth/logout').set('Origin', ORIGIN).set('X-Kairo-Client', 'web');
    await disconnected;

    bobSocket.disconnect();
  });
});
