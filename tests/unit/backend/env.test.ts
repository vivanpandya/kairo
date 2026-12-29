import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../backend/src/config/env.js';

const baseEnv = {
  NODE_ENV: 'development',
  JWT_SECRET: 'a-very-strong-local-secret-value-123456',
  APP_ORIGIN: 'http://localhost:3000',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/kairo_dev',
  REDIS_URL: 'redis://127.0.0.1:6379',
  AI_PROVIDER: 'demo',
};

describe('loadConfig', () => {
  it('accepts valid local development configuration', () => {
    const config = loadConfig(baseEnv);
    expect(config.isProduction).toBe(false);
    expect(config.allowedOrigins).toEqual(['http://localhost:3000']);
    expect(config.aiProvider).toBe('demo');
  });

  it('rejects demo provider in production', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://kairo.example.com',
        WEBAUTHN_ORIGIN: 'https://kairo.example.com',
        AI_PROVIDER: 'demo',
      }),
    ).toThrow(/requires AI_PROVIDER=gemini/);
  });

  it('rejects HTTP origins in production and wildcard origins everywhere', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        APP_ORIGIN: 'http://kairo.example.com',
        AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'fake-key-for-validation-test',
      }),
    ).toThrow(/HTTPS/);

    expect(() =>
      loadConfig({
        ...baseEnv,
        APP_ORIGIN: 'https://*.vercel.app',
      }),
    ).toThrow(/Wildcard/);
  });

  it('requires GEMINI_API_KEY when AI_PROVIDER=gemini', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: '',
      }),
    ).toThrow(/GEMINI_API_KEY/);
  });

  it('rejects test provider outside NODE_ENV=test', () => {
    expect(() =>
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'development',
        AI_PROVIDER: 'test',
      }),
    ).toThrow(/only permitted when NODE_ENV=test/);
  });

  it('rejects weak JWT secrets and inverted timeouts', () => {
    expect(() => loadConfig({ ...baseEnv, JWT_SECRET: 'too-short' })).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({
        ...baseEnv,
        AI_FIRST_TEXT_TIMEOUT_MS: '90000',
        AI_DEADLINE_MS: '30000',
      }),
    ).toThrow(/AI_FIRST_TEXT_TIMEOUT_MS/);
  });
});
