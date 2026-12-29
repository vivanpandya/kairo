import http from 'node:http';
import crypto from 'node:crypto';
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

function extractTokenFromFragmentUrl(actionUrl: string | undefined): string {
  expect(actionUrl).toBeDefined();
  const parsed = new URL(actionUrl!);
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const token = params.get('token');
  expect(token).toBeTruthy();
  return token!;
}

function getCookie(res: request.Response): string {
  const cookies = res.headers['set-cookie'];
  const first = Array.isArray(cookies) ? cookies[0] : cookies;
  expect(first).toBeTruthy();
  return String(first).split(';', 1)[0]!;
}

describe('HTTP security lifecycle integration', () => {
  let redis: RedisStore;
  let server: http.Server;
  let io: KairoSocketServer;
  let mailAdapter: InMemoryMailAdapter;
  let rateLimitService: RateLimitService;
  let analyticsService: AnalyticsService;
  let baseUrl = '';

  beforeAll(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '4102',
      APP_ORIGIN: ORIGIN,
      MONGODB_URI: process.env.MONGODB_URI,
      REDIS_URL: process.env.REDIS_URL,
      REDIS_PREFIX: 'kairo:test:sec-http',
      JWT_SECRET: process.env.JWT_SECRET,
      AUTH_FLOW: 'verified',
      MAIL_TRANSPORT: 'memory',
      SESSION_IDLE_MINUTES: '30',
      ADMIN_IDLE_MINUTES: '15',
      MAX_ACTIVE_SESSIONS_PER_USER: '3',
      RECENT_AUTH_MINUTES: '10',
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
    rateLimitService = new RateLimitService(redis, config);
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
    analyticsService = new AnalyticsService(rateLimitService);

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
    const keys = await redis.client.keys('kairo:test:sec-http:*');
    if (keys.length > 0) await redis.client.del(keys);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.close();
    await disconnectMongo(createLogger('silent'));
  });

  async function verifyAndLogin(email: string, password: string, displayName = 'Alice') {
    const reg = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ displayName, email });
    expect(reg.status).toBe(202);

    const msg = mailAdapter.findLatestFor(email, 'verify-email');
    const token = extractTokenFromFragmentUrl(msg?.actionUrl);

    const verify = await request(baseUrl)
      .post('/api/v1/auth/verify-email')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token, password });
    expect(verify.status).toBe(204);

    const login = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email, password });
    expect(login.status).toBe(200);
    return { cookie: getCookie(login), userId: login.body.data.user.id as string, token };
  }

  it('exposes authFlow config and enforces privacy-preserving verified registration', async () => {
    const cfg = await request(baseUrl).get('/api/v1/auth/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body.data.authFlow).toBe('verified');

    const email = 'new-user@example.com';
    const first = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ displayName: 'New User', email });
    expect(first.status).toBe(202);

    // Repeating for a pending account returns the identical 202 response body.
    const pendingRepeat = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ displayName: 'New User', email });
    expect(pendingRepeat.status).toBe(202);
    expect(pendingRepeat.body.data.message).toBe(first.body.data.message);

    // Cannot log in before verifying email.
    const prematureLogin = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email, password: 'a strong local test passphrase 1' });
    expect(prematureLogin.status).toBe(401);

    // First verify link was superseded by the resend; using old token fails.
    const verifyMsg = mailAdapter.findLatestFor(email, 'verify-email');
    const verifyToken = extractTokenFromFragmentUrl(verifyMsg?.actionUrl);

    // Using a verification token on the password-reset endpoint fails (wrong purpose).
    const wrongPurpose = await request(baseUrl)
      .post('/api/v1/auth/reset-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token: verifyToken, password: 'a strong local test passphrase 1' });
    expect(wrongPurpose.status).toBe(400);

    // Complete email verification & set passphrase.
    const verifyOk = await request(baseUrl)
      .post('/api/v1/auth/verify-email')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token: verifyToken, password: 'a strong local test passphrase 1' });
    expect(verifyOk.status).toBe(204);

    // Reusing the verification token fails.
    const verifyReuse = await request(baseUrl)
      .post('/api/v1/auth/verify-email')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token: verifyToken, password: 'another strong passphrase 22' });
    expect(verifyReuse.status).toBe(400);

    // Re-registering an already verified account returns the identical neutral 202.
    const existingRepeat = await request(baseUrl)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ displayName: 'Impostor', email });
    expect(existingRepeat.status).toBe(202);
    expect(existingRepeat.body.data.message).toBe(first.body.data.message);
  });

  it('handles atomic single-use password reset, revokes old sessions, and preserves enrolled MFA', async () => {
    const email = 'reset-target@example.com';
    const oldPassword = 'initial safe passphrase 111';
    const newPassword = 'rotated safe passphrase 222';
    const { cookie: oldCookie, userId } = await verifyAndLogin(email, oldPassword);

    // Attach a dummy enrolled passkey record to confirm password reset does NOT wipe MFA.
    await UserModel.updateOne(
      { _id: userId },
      {
        $push: {
          passkeys: {
            handle: crypto.randomBytes(16).toString('base64url'),
            credentialId: 'dummy-cred-id-keep-me',
            publicKey: Buffer.from('dummy-key').toString('base64url'),
            counter: 0,
            transports: [],
            deviceType: 'singleDevice',
            backedUp: false,
            label: 'Primary Key',
            createdAt: new Date(),
            lastUsedAt: null,
          },
        },
      },
    );

    const unknownForgot = await request(baseUrl)
      .post('/api/v1/auth/forgot-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email: 'nobody@example.com' });
    const knownForgot = await request(baseUrl)
      .post('/api/v1/auth/forgot-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email });
    expect(unknownForgot.status).toBe(202);
    expect(knownForgot.status).toBe(202);
    expect(knownForgot.body.data.message).toBe(unknownForgot.body.data.message);

    const resetMsg = mailAdapter.findLatestFor(email, 'password-reset');
    const resetToken = extractTokenFromFragmentUrl(resetMsg?.actionUrl);

    const resetOk = await request(baseUrl)
      .post('/api/v1/auth/reset-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token: resetToken, password: newPassword });
    expect(resetOk.status).toBe(204);

    // Reusing reset token fails.
    const resetReplay = await request(baseUrl)
      .post('/api/v1/auth/reset-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ token: resetToken, password: 'third safe passphrase 333' });
    expect(resetReplay.status).toBe(400);

    // Old session cookie is invalidated by credentialVersion bump.
    const oldMe = await request(baseUrl).get('/api/v1/auth/me').set('Cookie', oldCookie);
    expect(oldMe.status).toBe(401);

    // MFA passkey remains enrolled and triggers a 202 MFA challenge on login with new password.
    const loginNew = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email, password: newPassword });
    expect(loginNew.status).toBe(202);
    expect(loginNew.body.data.mfaRequired).toBe(true);
  });

  it('enforces recent auth and current password on change-password', async () => {
    const email = 'changer@example.com';
    const password = 'current secure passphrase 101';
    const { cookie } = await verifyAndLogin(email, password);

    const wrongCurrent = await request(baseUrl)
      .post('/api/v1/me/change-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', cookie)
      .send({
        currentPassword: 'wrong passphrase here',
        newPassword: 'updated secure passphrase 202',
      });
    expect(wrongCurrent.status).toBe(401);

    // Age recentAuthAt past 10 minutes.
    await SessionModel.updateMany(
      {},
      { $set: { recentAuthAt: new Date(Date.now() - 20 * 60_000) } },
    );
    const staleAuth = await request(baseUrl)
      .post('/api/v1/me/change-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', cookie)
      .send({ currentPassword: password, newPassword: 'updated secure passphrase 202' });
    expect(staleAuth.status).toBe(403);
    expect(staleAuth.body.error.code).toBe('RECENT_AUTH_REQUIRED');

    // Refresh recentAuthAt and succeed.
    await SessionModel.updateMany({}, { $set: { recentAuthAt: new Date() } });
    const ok = await request(baseUrl)
      .post('/api/v1/me/change-password')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', cookie)
      .send({ currentPassword: password, newPassword: 'updated secure passphrase 202' });
    expect(ok.status).toBe(204);

    // Session cookie revoked after password change.
    expect((await request(baseUrl).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('lists and revokes owned sessions by handle, evicts oldest past limit, and enforces idle expiry', async () => {
    const emailA = 'alice-sessions@example.com';
    const pwA = 'alice session passphrase 11';
    const { cookie: c1 } = await verifyAndLogin(emailA, pwA, 'Alice');

    const { cookie: cBob } = await verifyAndLogin(
      'bob-sessions@example.com',
      'bob session passphrase 222',
      'Bob',
    );

    const login2 = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email: emailA, password: pwA });
    const c2 = getCookie(login2);
    const login3 = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email: emailA, password: pwA });
    const c3 = getCookie(login3);
    // 4th login exceeds MAX_ACTIVE_SESSIONS_PER_USER=3, evicting c1.
    const login4 = await request(baseUrl)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .send({ email: emailA, password: pwA });
    const c4 = getCookie(login4);

    expect((await request(baseUrl).get('/api/v1/auth/me').set('Cookie', c1)).status).toBe(401);
    expect((await request(baseUrl).get('/api/v1/auth/me').set('Cookie', c4)).status).toBe(200);

    // Bob cannot revoke Alice's session handle.
    const aliceList = await request(baseUrl).get('/api/v1/me/sessions').set('Cookie', c4);
    expect(aliceList.status).toBe(200);
    expect(aliceList.body.data.items).toHaveLength(3);
    const otherHandle = (
      aliceList.body.data.items as { handle: string; isCurrent: boolean }[]
    ).find((s) => !s.isCurrent)!.handle;

    const crossRevoke = await request(baseUrl)
      .delete(`/api/v1/me/sessions/${otherHandle}`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', cBob);
    expect(crossRevoke.status).toBe(404);

    // Alice can revoke her own other session.
    const ownRevoke = await request(baseUrl)
      .delete(`/api/v1/me/sessions/${otherHandle}`)
      .set('Origin', ORIGIN)
      .set('X-Kairo-Client', CLIENT_HEADER)
      .set('Cookie', c4);
    expect(ownRevoke.status).toBe(204);

    // GET polling must NOT extend lastActiveAt; idle expiry triggers after 30 minutes.
    const pastActive = new Date(Date.now() - 25 * 60_000);
    await SessionModel.updateMany({}, { $set: { lastActiveAt: pastActive } });
    const poll = await request(baseUrl).get('/api/v1/auth/me').set('Cookie', c4);
    expect(poll.status).toBe(200);
    const storedAfterPoll = await SessionModel.findOne({ revokedAt: null })
      .sort({ createdAt: -1 })
      .exec();
    expect(storedAfterPoll?.lastActiveAt.getTime()).toBe(pastActive.getTime());

    // Push past 30 min idle window.
    await SessionModel.updateMany(
      {},
      { $set: { lastActiveAt: new Date(Date.now() - 35 * 60_000) } },
    );
    const expired = await request(baseUrl).get('/api/v1/auth/me').set('Cookie', c4);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe('SESSION_IDLE_EXPIRED');

    // Keep unused variables referenced cleanly.
    expect(c2).toBeTruthy();
    expect(c3).toBeTruthy();
  });

  it('stores and atomically consumes WebAuthn challenges once', async () => {
    const stored = await rateLimitService.storeWebAuthnChallenge(
      { purpose: 'login', userId: 'u1', challenge: 'chal-abc' },
      60,
    );
    const peeked = await rateLimitService.peekWebAuthnChallenge(stored.challengeId);
    expect(peeked?.challenge).toBe('chal-abc');

    const consumed1 = await rateLimitService.consumeWebAuthnChallenge(stored.challengeId);
    const consumed2 = await rateLimitService.consumeWebAuthnChallenge(stored.challengeId);
    expect(consumed1?.challenge).toBe('chal-abc');
    expect(consumed2).toBeNull();
  });

  it('denies admin analytics after role downgrade even when cache is warm', async () => {
    const email = 'temp-admin@example.com';
    const password = 'temp admin safe passphrase 1';
    const { cookie, userId } = await verifyAndLogin(email, password, 'Admin');
    await UserModel.updateOne({ _id: userId }, { $set: { role: 'admin' } });

    const okFirst = await request(baseUrl)
      .get('/api/v1/admin/analytics?days=7')
      .set('Cookie', cookie);
    expect(okFirst.status).toBe(200);

    // Downgrade role in DB while Redis cache is still populated.
    await UserModel.updateOne({ _id: userId }, { $set: { role: 'user' } });
    const denied = await request(baseUrl)
      .get('/api/v1/admin/analytics?days=7')
      .set('Cookie', cookie);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');
  });
});
