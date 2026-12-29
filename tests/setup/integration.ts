const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/kairo_test';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';

// Safety guard: refuse to run integration tests against non-disposable databases.
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):27018\/kairo_test/.test(mongoUri)) {
  throw new Error(`Refusing to run integration tests against non-test MONGODB_URI: ${mongoUri}`);
}

if (!/^redis:\/\/(127\.0\.0\.1|localhost):6380/.test(redisUrl)) {
  throw new Error(`Refusing to run integration tests against non-test REDIS_URL: ${redisUrl}`);
}

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = mongoUri;
process.env.REDIS_URL = redisUrl;
process.env.REDIS_PREFIX = process.env.REDIS_PREFIX ?? 'kairo:test';
process.env.JWT_SECRET = 'integration-test-jwt-secret-at-least-32-chars';
process.env.AI_PROVIDER = 'test';
process.env.APP_ORIGIN = 'http://127.0.0.1:3100';
process.env.LOG_LEVEL = 'silent';
