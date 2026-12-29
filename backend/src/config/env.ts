import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load backend/.env only when not running inside isolated test mode.
if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

const allowedNodeEnvs = ['development', 'test', 'production'] as const;
const allowedProviders = ['demo', 'gemini', 'test'] as const;
const allowedAuthFlows = ['local-demo', 'verified'] as const;
const allowedMailTransports = ['memory', 'webhook'] as const;

const envSchema = z.object({
  NODE_ENV: z.enum(allowedNodeEnvs).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/kairo_dev'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  REDIS_PREFIX: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9:_-]+$/)
    .default('kairo:dev'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long.'),
  AUTH_FLOW: z.enum(allowedAuthFlows).default('local-demo'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(720).default(30),
  ADMIN_IDLE_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  MAX_ACTIVE_SESSIONS_PER_USER: z.coerce.number().int().min(1).max(20).default(5),
  RECENT_AUTH_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  EMAIL_VERIFY_TTL_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  WEBAUTHN_RP_ID: z.string().min(1).max(253).default('localhost'),
  WEBAUTHN_RP_NAME: z.string().min(1).max(64).default('Kairo'),
  WEBAUTHN_ORIGIN: z.string().min(1).default('http://localhost:3000'),
  MAIL_TRANSPORT: z.enum(allowedMailTransports).default('memory'),
  MAIL_FROM: z.string().default('no-reply@kairo.local'),
  MAIL_API_KEY: z.string().default(''),
  MAIL_WEBHOOK_URL: z.string().default(''),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  AI_PROVIDER: z.enum(allowedProviders).default('demo'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().min(1).max(120).default('gemini-3.5-flash-lite'),
  AI_USER_RPM: z.coerce.number().int().min(1).max(1000).default(5),
  AI_PROJECT_RPM: z.coerce.number().int().min(1).max(5000).default(5),
  AI_PROJECT_DAILY_CAP: z.coerce.number().int().min(1).max(100000).default(20),
  AI_MAX_CONCURRENT: z.coerce.number().int().min(1).max(50).default(2),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(8192).default(1024),
  AI_FIRST_TEXT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(20000),
  AI_DEADLINE_MS: z.coerce.number().int().min(1000).max(180000).default(90000),
  AUTH_IP_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
  AUTH_ACCOUNT_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
  AUTH_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).max(3600).default(900),
  MAINTENANCE_INTERVAL_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
  MAINTENANCE_GRACE_MS: z.coerce.number().int().min(1000).max(300000).default(15000),
  EMPTY_CONVERSATION_TTL_MS: z.coerce.number().int().min(60000).max(604800000).default(86400000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  isTest: boolean;
  port: number;
  allowedOrigins: string[];
  mongodbUri: string;
  redisUrl: string;
  redisPrefix: string;
  jwtSecret: string;
  authFlow: 'local-demo' | 'verified';
  sessionTtlHours: number;
  sessionTtlMs: number;
  sessionIdleMinutes: number;
  sessionIdleMs: number;
  adminIdleMinutes: number;
  adminIdleMs: number;
  maxActiveSessionsPerUser: number;
  recentAuthMinutes: number;
  recentAuthMs: number;
  emailVerifyTtlMinutes: number;
  emailVerifyTtlMs: number;
  passwordResetTtlMinutes: number;
  passwordResetTtlMs: number;
  webauthnRpId: string;
  webauthnRpName: string;
  webauthnOrigin: string;
  mailTransport: 'memory' | 'webhook';
  mailFrom: string;
  mailApiKey: string;
  mailWebhookUrl: string;
  trustProxyHops: number;
  aiProvider: 'demo' | 'gemini' | 'test';
  geminiApiKey: string;
  geminiModel: string;
  aiUserRpm: number;
  aiProjectRpm: number;
  aiProjectDailyCap: number;
  aiMaxConcurrent: number;
  aiMaxOutputTokens: number;
  aiFirstTextTimeoutMs: number;
  aiDeadlineMs: number;
  authIpLimitMax: number;
  authAccountLimitMax: number;
  authLimitWindowSeconds: number;
  maintenanceIntervalMs: number;
  maintenanceGraceMs: number;
  emptyConversationTtlMs: number;
  logLevel: string;
}

function parseOrigins(raw: string, isProduction: boolean): string[] {
  const parts = raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('APP_ORIGIN must specify at least one exact browser origin.');
  }
  const normalized: string[] = [];
  for (const origin of parts) {
    if (origin.includes('*')) {
      throw new Error(`Wildcard APP_ORIGIN is not permitted: ${origin}`);
    }
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported APP_ORIGIN protocol: ${origin}`);
    }
    if (isProduction && parsed.protocol !== 'https:') {
      throw new Error(`Production APP_ORIGIN must use HTTPS: ${origin}`);
    }
    if (parsed.username || parsed.password) {
      throw new Error('APP_ORIGIN cannot include credentials.');
    }
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error(`APP_ORIGIN must be an origin without path, query, or hash: ${origin}`);
    }
    normalized.push(parsed.origin);
  }
  return normalized;
}

function validateUriProtocol(uri: string, allowedProtocols: string[], name: string): void {
  const matched = allowedProtocols.some((proto) => uri.startsWith(`${proto}://`));
  if (!matched) {
    throw new Error(`${name} must use one of: ${allowedProtocols.join(', ')}.`);
  }
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const isProduction = data.NODE_ENV === 'production';
  const isTest = data.NODE_ENV === 'test';

  validateUriProtocol(data.MONGODB_URI, ['mongodb', 'mongodb+srv'], 'MONGODB_URI');
  validateUriProtocol(data.REDIS_URL, ['redis', 'rediss'], 'REDIS_URL');
  const allowedOrigins = parseOrigins(data.APP_ORIGIN, isProduction);

  const webauthnParsed = new URL(data.WEBAUTHN_ORIGIN);
  if (webauthnParsed.username || webauthnParsed.password) {
    throw new Error('WEBAUTHN_ORIGIN cannot include credentials.');
  }
  if (isProduction && webauthnParsed.protocol !== 'https:') {
    throw new Error('Production WEBAUTHN_ORIGIN must use HTTPS.');
  }
  const webauthnOrigin = webauthnParsed.origin;

  if (data.AI_FIRST_TEXT_TIMEOUT_MS >= data.AI_DEADLINE_MS) {
    throw new Error('AI_FIRST_TEXT_TIMEOUT_MS must be less than AI_DEADLINE_MS.');
  }

  if (isProduction && data.AI_PROVIDER !== 'gemini') {
    throw new Error(
      'Production mode requires AI_PROVIDER=gemini. Demo and test modes are rejected.',
    );
  }

  if (isProduction && data.AUTH_FLOW !== 'verified') {
    throw new Error('Production mode requires AUTH_FLOW=verified.');
  }

  if (isProduction && data.MAIL_TRANSPORT === 'memory') {
    throw new Error('Production mode cannot use MAIL_TRANSPORT=memory.');
  }

  if (data.MAIL_TRANSPORT === 'webhook') {
    if (!data.MAIL_WEBHOOK_URL || !data.MAIL_API_KEY) {
      throw new Error('MAIL_WEBHOOK_URL and MAIL_API_KEY are required for webhook mail transport.');
    }
    const mailUrl = new URL(data.MAIL_WEBHOOK_URL);
    if (isProduction && mailUrl.protocol !== 'https:') {
      throw new Error('Production MAIL_WEBHOOK_URL must use HTTPS.');
    }
  }

  if (data.AI_PROVIDER === 'gemini' && data.GEMINI_API_KEY.trim().length === 0) {
    throw new Error('GEMINI_API_KEY is required when AI_PROVIDER=gemini.');
  }

  if (data.AI_PROVIDER === 'test' && !isTest) {
    throw new Error('AI_PROVIDER=test is only permitted when NODE_ENV=test.');
  }

  return {
    nodeEnv: data.NODE_ENV,
    isProduction,
    isTest,
    port: data.PORT,
    allowedOrigins,
    mongodbUri: data.MONGODB_URI,
    redisUrl: data.REDIS_URL,
    redisPrefix: data.REDIS_PREFIX,
    jwtSecret: data.JWT_SECRET,
    authFlow: data.AUTH_FLOW,
    sessionTtlHours: data.SESSION_TTL_HOURS,
    sessionTtlMs: data.SESSION_TTL_HOURS * 60 * 60 * 1000,
    sessionIdleMinutes: data.SESSION_IDLE_MINUTES,
    sessionIdleMs: data.SESSION_IDLE_MINUTES * 60 * 1000,
    adminIdleMinutes: data.ADMIN_IDLE_MINUTES,
    adminIdleMs: data.ADMIN_IDLE_MINUTES * 60 * 1000,
    maxActiveSessionsPerUser: data.MAX_ACTIVE_SESSIONS_PER_USER,
    recentAuthMinutes: data.RECENT_AUTH_MINUTES,
    recentAuthMs: data.RECENT_AUTH_MINUTES * 60 * 1000,
    emailVerifyTtlMinutes: data.EMAIL_VERIFY_TTL_MINUTES,
    emailVerifyTtlMs: data.EMAIL_VERIFY_TTL_MINUTES * 60 * 1000,
    passwordResetTtlMinutes: data.PASSWORD_RESET_TTL_MINUTES,
    passwordResetTtlMs: data.PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
    webauthnRpId: data.WEBAUTHN_RP_ID,
    webauthnRpName: data.WEBAUTHN_RP_NAME,
    webauthnOrigin,
    mailTransport: data.MAIL_TRANSPORT,
    mailFrom: data.MAIL_FROM,
    mailApiKey: data.MAIL_API_KEY,
    mailWebhookUrl: data.MAIL_WEBHOOK_URL,
    trustProxyHops: data.TRUST_PROXY_HOPS,
    aiProvider: data.AI_PROVIDER,
    geminiApiKey: data.GEMINI_API_KEY,
    geminiModel: data.GEMINI_MODEL,
    aiUserRpm: data.AI_USER_RPM,
    aiProjectRpm: data.AI_PROJECT_RPM,
    aiProjectDailyCap: data.AI_PROJECT_DAILY_CAP,
    aiMaxConcurrent: data.AI_MAX_CONCURRENT,
    aiMaxOutputTokens: data.AI_MAX_OUTPUT_TOKENS,
    aiFirstTextTimeoutMs: data.AI_FIRST_TEXT_TIMEOUT_MS,
    aiDeadlineMs: data.AI_DEADLINE_MS,
    authIpLimitMax: data.AUTH_IP_LIMIT_MAX,
    authAccountLimitMax: data.AUTH_ACCOUNT_LIMIT_MAX,
    authLimitWindowSeconds: data.AUTH_LIMIT_WINDOW_SECONDS,
    maintenanceIntervalMs: data.MAINTENANCE_INTERVAL_MS,
    maintenanceGraceMs: data.MAINTENANCE_GRACE_MS,
    emptyConversationTtlMs: data.EMPTY_CONVERSATION_TTL_MS,
    logLevel: data.LOG_LEVEL,
  };
}
