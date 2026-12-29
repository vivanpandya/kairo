import http from 'node:http';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { Server } from 'socket.io';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
const CLIENT_HEADER = 'web';

describe('HTTP API integration', () => {
  let redis: RedisStore;
  let server: http.Server;
  let io: KairoSocketServer;
  let chatService: ChatService;
  let baseUrl = '';

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '4100',
      APP_ORIGIN: ORIGIN,
      MONGODB_URI: process.env.MONGODB_URI,
      REDIS_URL: process.env.REDIS_URL,
      REDIS_PREFIX: 'kairo:test:http',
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
    const authService = new AuthService(config, 'test', 'kairo-test-deterministic', (sid) =>
      disconnectSessionSockets(io, sid),
    );
    const aiProvider = new DeterministicTestProvider();
    chatService = new ChatService(config, aiProvider, rateLimitService, logger, eventBus);
    const conversationService = new ConversationService({
      emitConversationChanged: (u, e) => eventBus.emitConversationChanged(u, e),
      abortActiveConversationTurn: (cid) => chatService.abortActiveConversationTurn(cid),
    });
    const analyticsService = new AnalyticsService(rateLimitService);

    registerChatHandlers({ io, config, authService, rateLimitService, chatService, logger });
    const app = createApp({
      config,
      logger,
      redis,
      authService,
      conversationService,
      chatService,
      analyticsService,
      rateLimitService,
    });
    server.on('request', app);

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
    if (keys.length > 0) {
      await redis.client.del(keys);
    }
  });

  afterAll(async () => {
    await chatService.abortAllActive();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.close();
    await disconnectMongo(createLogger('silent'));
  });

  it('revokes all of the caller’s sessions while preserving another account', async () => {
    const first = request.agent(baseUrl);
    const second = request.agent(baseUrl);
    const other = request.agent(baseUrl);
    const headers = { Origin: ORIGIN, 'X-Kairo-Client': CLIENT_HEADER };
    const credentials = { email: 'local-a@example.com', password: 'synthetic local account A' };
    await first
      .post('/api/v1/auth/register')
      .set(headers)
      .send({ ...credentials, displayName: 'Local A' })
      .expect(201);
    await second.post('/api/v1/auth/login').set(headers).send(credentials).expect(200);
    await other
      .post('/api/v1/auth/register')
      .set(headers)
      .send({
        displayName: 'Local B',
        email: 'local-b@example.com',
        password: 'synthetic local account B',
      })
      .expect(201);
    await request(baseUrl).post('/api/v1/auth/logout-all').set(headers).expect(401);
    await first.post('/api/v1/auth/logout-all').set(headers).expect(204);
    await first.get('/api/v1/auth/me').expect(401);
    await second.get('/api/v1/auth/me').expect(401);
    await other.get('/api/v1/auth/me').expect(200);
  });

  it('reports live and ready health endpoints without auth', async () => {
    const live = await request(baseUrl).get('/api/v1/health/live');
    expect(live.status).toBe(200);
    expect(live.body.data.status).toBe('ok');

    const ready = await request(baseUrl).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.data.dependencies).toEqual({ mongo: 'up', redis: 'up' });
  });

  it('enforces CSRF Origin and X-Kairo-Client header on unsafe routes', async () => {
    const missingOrigin = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email: 'a@b.com', password: 'password1234' });
    expect(missingOrigin.status).toBe(403);
    expect(missingOrigin.body.error.code).toBe('CSRF_FAILED');

    const missingHeader = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: 'a@b.com', password: 'password1234' });
    expect(missingHeader.status).toBe(403);
    expect(missingHeader.body.error.code).toBe('CSRF_FAILED');

    const wrongType = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Content-Type', 'text/plain')
      .send('hello');
    expect(wrongType.status).toBe(415);
  });

  it('registers, rejects duplicate email, handles login/logout, and isolates two accounts', async () => {
    const alice = request.agent(baseUrl);
    const bob = request.agent(baseUrl);

    const regAlice = await alice
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({
        displayName: 'Alice',
        email: 'Alice@Example.com',
        password: 'amber harbor lantern kettle',
      });
    expect(regAlice.status).toBe(201);
    expect(regAlice.body.data.user.email).toBe('alice@example.com');
    expect(regAlice.body.data.user.role).toBe('user');
    expect(regAlice.headers['set-cookie']?.[0]).toContain('HttpOnly');
    expect(regAlice.headers['set-cookie']?.[0]).toContain('SameSite=Lax');

    const dup = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({
        displayName: 'Alice 2',
        email: 'alice@example.com',
        password: 'another long valid passphrase',
      });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');

    await bob
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({
        displayName: 'Bob',
        email: 'bob@example.com',
        password: 'bob strong passphrase 1234',
      });

    // Alice creates a conversation and sends a turn.
    const convRes = await alice
      .post('/api/v1/conversations')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ clientCreateId: crypto.randomUUID(), mode: 'professional' });
    expect(convRes.status).toBe(201);
    const convId = convRes.body.data.id as string;

    const reqId = crypto.randomUUID();
    const sendRes = await alice
      .post(`/api/v1/conversations/${convId}/turns`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ requestId: reqId, text: 'Explain stacks clearly' });
    expect(sendRes.status).toBe(202);
    const turnId = sendRes.body.data.id as string;

    // Exact replay returns 200 with same turn ID.
    const replayRes = await alice
      .post(`/api/v1/conversations/${convId}/turns`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ requestId: reqId, text: 'Explain stacks clearly' });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.id).toBe(turnId);

    // Same requestId with different text returns IDEMPOTENCY_CONFLICT.
    const conflictRes = await alice
      .post(`/api/v1/conversations/${convId}/turns`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ requestId: reqId, text: 'Different prompt' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    // Bob cannot read, rename, delete, stop, or rate Alice's conversation or turn.
    expect((await bob.get(`/api/v1/conversations/${convId}`)).status).toBe(404);
    expect(
      (
        await bob
          .patch(`/api/v1/conversations/${convId}`)
          .set('Origin', ORIGIN)
          .set('X-Kairo-Client', CLIENT_HEADER)
          .send({ title: 'Hijacked' })
      ).status,
    ).toBe(404);
    expect(
      (
        await bob
          .delete(`/api/v1/conversations/${convId}`)
          .set('Origin', ORIGIN)
          .set('X-Kairo-Client', CLIENT_HEADER)
      ).status,
    ).toBe(404);
    expect(
      (
        await bob
          .put(`/api/v1/conversations/${convId}/turns/${turnId}/rating`)
          .set('Origin', ORIGIN)
          .set('X-Kairo-Client', CLIENT_HEADER)
          .send({ rating: 'up' })
      ).status,
    ).toBe(404);

    // Wait for completion, then rate and check admin authorization.
    await chatService.waitForAllActive();
    const completed = await alice.get(`/api/v1/conversations/${convId}/turns/${turnId}`);
    expect(completed.body.data.status).toBe('completed');

    const rated = await alice
      .put(`/api/v1/conversations/${convId}/turns/${turnId}/rating`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ rating: 'up' });
    expect(rated.status).toBe(200);
    expect(rated.body.data.rating).toBe('up');

    // Regular user gets 403 on admin analytics.
    expect((await alice.get('/api/v1/admin/analytics?days=7')).status).toBe(403);

    // Promote Alice in MongoDB directly and verify exact aggregates.
    await UserModel.updateOne(
      { _id: new mongoose.Types.ObjectId(regAlice.body.data.user.id) },
      { $set: { role: 'admin' } },
    );
    const analytics = await alice.get('/api/v1/admin/analytics?days=7');
    expect(analytics.status).toBe(200);
    expect(analytics.body.data.totalUsers).toBe(2);
    expect(analytics.body.data.activeUsers).toBe(1);
    expect(analytics.body.data.acceptedTurns).toBe(1);
    expect(analytics.body.data.completedTurns).toBe(1);
    expect(analytics.body.data.ratingsUp).toBe(1);
    expect(analytics.body.data.ratingsDown).toBe(0);

    // Second hit returns cached result.
    const cachedAnalytics = await alice.get('/api/v1/admin/analytics?days=7');
    expect(cachedAnalytics.body.data.fromCache).toBe(true);

    // Logout revokes session server-side immediately.
    const logout = await alice
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER);
    expect(logout.status).toBe(204);
    expect((await alice.get('/api/v1/auth/me')).status).toBe(401);
  });
});
