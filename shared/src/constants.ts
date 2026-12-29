export const APP_NAME = 'Kairo';
export const CLIENT_HEADER_NAME = 'x-kairo-client';
export const CLIENT_HEADER_VALUE = 'web';
export const REQUEST_ID_HEADER = 'x-request-id';
export const SESSION_COOKIE_LOCAL = 'kairo_session';
export const SESSION_COOKIE_PROD = '__Host-kairo';

export const LIMITS = {
  DISPLAY_NAME_MIN: 1,
  DISPLAY_NAME_MAX: 50,
  ASSISTANT_NAME_MIN: 1,
  ASSISTANT_NAME_MAX: 32,
  PASSWORD_MIN: 15,
  PASSWORD_MAX: 128,
  EMAIL_MAX: 254,
  TITLE_MIN: 1,
  TITLE_MAX: 100,
  PROMPT_MIN: 1,
  PROMPT_MAX_CODE_POINTS: 8000,
  PROMPT_COUNTER_THRESHOLD: 7000,
  CONTEXT_MAX_PAIRS: 10,
  CONTEXT_MAX_CODE_POINTS: 24000,
  CONVERSATIONS_PAGE_DEFAULT: 20,
  TURNS_PAGE_DEFAULT: 30,
  PAGE_MAX: 50,
  SEARCH_QUERY_MAX: 100,
  HTTP_BODY_MAX_BYTES: 64 * 1024,
  SOCKET_PAYLOAD_MAX_BYTES: 64 * 1024,
  SOCKET_TICKET_TTL_SECONDS: 30,
  ANALYTICS_CACHE_TTL_SECONDS: 30,
} as const;

export const USER_ROLES = ['user', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const THEMES = ['dark', 'light', 'system'] as const;
export type ThemePreference = (typeof THEMES)[number];

export const CHAT_MODES = ['casual', 'professional', 'creative'] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

export const CHAT_MODE_META: Record<ChatMode, { label: string; description: string }> = {
  casual: {
    label: 'Casual',
    description: 'Warm, concise, and conversational for everyday questions.',
  },
  professional: {
    label: 'Professional',
    description: 'Clear, structured, and technical for work and engineering.',
  },
  creative: {
    label: 'Creative',
    description: 'Exploratory, vivid, and imaginative for writing and brainstorming.',
  },
};

export const TURN_STATUSES = [
  'generating',
  'completed',
  'cancelled',
  'failed',
  'blocked',
  'interrupted',
] as const;
export type TurnStatus = (typeof TURN_STATUSES)[number];

export const TERMINAL_TURN_STATUSES = [
  'completed',
  'cancelled',
  'failed',
  'blocked',
  'interrupted',
] as const;
export type TerminalTurnStatus = (typeof TERMINAL_TURN_STATUSES)[number];

export function isTerminalTurnStatus(status: TurnStatus): status is TerminalTurnStatus {
  return status !== 'generating';
}

export const RATING_VALUES = ['up', 'down'] as const;
export type RatingValue = (typeof RATING_VALUES)[number];

export const ANALYTICS_DAYS_OPTIONS = [7, 30] as const;
export type AnalyticsDays = (typeof ANALYTICS_DAYS_OPTIONS)[number];

export const ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'EMAIL_TAKEN',
  'FORBIDDEN',
  'NOT_FOUND',
  'CSRF_FAILED',
  'CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'CHAT_BUSY',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'RATE_LIMITED',
  'PROJECT_BUDGET_EXCEEDED',
  'PROVIDER_QUOTA_EXCEEDED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'FIRST_TEXT_TIMEOUT',
  'SAFETY_BLOCKED',
  'OUTPUT_TRUNCATED',
  'EMPTY_RESPONSE',
  'STREAM_INTERRUPTED',
  'DEPENDENCY_UNAVAILABLE',
  'PERSISTENCE_FAILED',
  'INVALID_TICKET',
  'MFA_REQUIRED',
  'RECENT_AUTH_REQUIRED',
  'INVALID_TOKEN',
  'COMMON_PASSWORD',
  'FACTOR_RETENTION',
  'SESSION_IDLE_EXPIRED',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const CONVERSATION_CHANGE_TYPES = ['created', 'renamed', 'activity', 'deleted'] as const;
export type ConversationChangeType = (typeof CONVERSATION_CHANGE_TYPES)[number];

export interface PromptStarter {
  id: string;
  label: string;
  hint: string;
  prompt: string;
}

export const PROMPT_STARTERS: readonly PromptStarter[] = [
  {
    id: 'explain',
    label: 'Explain a concept',
    hint: 'Simple mental model first',
    prompt: 'Explain how a stack data structure works using three books on a desk.',
  },
  {
    id: 'review',
    label: 'Review some code',
    hint: 'Bugs, edge cases & clarity',
    prompt:
      'Review this TypeScript function for edge cases and readability:\n```ts\nfunction average(nums: number[]) {\n  return nums.reduce((a, b) => a + b, 0) / nums.length;\n}\n```',
  },
  {
    id: 'draft',
    label: 'Draft an email',
    hint: 'Concise and polite tone',
    prompt:
      'Draft a concise email to my internship mentor summarizing this week’s progress on our real-time chat app and asking for feedback.',
  },
  {
    id: 'brainstorm',
    label: 'Brainstorm ideas',
    hint: 'Structured creative angles',
    prompt:
      'Brainstorm 5 small weekend features we could add after launch to make a developer chat assistant more useful.',
  },
] as const;
