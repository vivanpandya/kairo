import type {
  AnalyticsDays,
  ChatMode,
  ConversationChangeType,
  ErrorCode,
  RatingValue,
  TerminalTurnStatus,
  ThemePreference,
  TurnStatus,
  UserRole,
} from './constants.js';

export type AiRuntimeMode = 'gemini' | 'demo' | 'test';

export interface PreferencesDto {
  theme: ThemePreference;
  assistantName: string;
  defaultMode: ChatMode;
  reduceMotion: boolean;
}

export interface PublicUserDto {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  emailVerified: boolean;
  mfaEnabled: boolean;
  mfaRecoveryRequired: boolean;
  preferences: PreferencesDto;
  createdAt: string;
}

export interface AuthSessionDto {
  user: PublicUserDto;
  aiMode: AiRuntimeMode;
  aiModel: string;
  authFlow: 'local-demo' | 'verified';
  sessionExpiresAt: string;
  idleExpiresAt: string;
  mfaVerified: boolean;
  restrictedRecovery: boolean;
}

export interface SessionDto {
  handle: string;
  isCurrent: boolean;
  mfaVerified: boolean;
  restrictedRecovery: boolean;
  userAgentLabel: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export interface PasskeyDto {
  handle: string;
  label: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface LoginMfaChallengeDto {
  mfaRequired: true;
  challengeId: string;
  expiresAt: string;
  options: Record<string, unknown>;
}

export interface RecoveryCodesDto {
  codes: string[];
  generatedAt: string;
}

export interface GenericMessageDto {
  message: string;
}

export interface SocketTicketDto {
  ticket: string;
  expiresAt: string;
}

export interface ConversationDto {
  id: string;
  clientCreateId: string;
  title: string;
  mode: ChatMode;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationListDto {
  items: ConversationDto[];
  nextCursor: string | null;
}

export interface TurnDto {
  id: string;
  conversationId: string;
  requestId: string;
  userText: string;
  assistantText: string;
  status: TurnStatus;
  model: string;
  startedAt: string;
  deadlineAt: string;
  finishedAt: string | null;
  firstTokenMs: number | null;
  durationMs: number | null;
  safeErrorCode: ErrorCode | null;
  safeErrorMessage: string | null;
  retryAfterSeconds: number | null;
  rating: RatingValue | null;
  retryOf: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TurnListDto {
  items: TurnDto[];
  nextCursor: string | null;
  activeTurnId: string | null;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  traceId: string;
  retryAfterSeconds?: number;
  fields?: FieldError[];
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

export interface ApiDataEnvelope<T> {
  data: T;
}

export interface DailyActivityPoint {
  date: string;
  activeUsers: number;
  acceptedTurns: number;
  completedTurns: number;
  failedTurns: number;
}

export interface AdminAnalyticsDto {
  days: AnalyticsDays;
  rangeStart: string;
  rangeEnd: string;
  generatedAt: string;
  cachedUntil: string | null;
  fromCache: boolean;
  totalUsers: number;
  activeUsers: number;
  acceptedTurns: number;
  terminalTurns: number;
  completedTurns: number;
  cancelledTurns: number;
  failedTurns: number;
  blockedTurns: number;
  interruptedTurns: number;
  completionRate: number | null;
  avgDurationMs: number | null;
  ratingsUp: number;
  ratingsDown: number;
  daily: DailyActivityPoint[];
  deletionNote: string;
}

export type SocketAckResult<T> = { ok: true; data: T } | { ok: false; error: ApiErrorBody };

export interface TurnStartedEvent {
  conversationId: string;
  turnId: string;
  requestId: string;
  turn: TurnDto;
}

export interface TurnDeltaEvent {
  conversationId: string;
  turnId: string;
  requestId: string;
  seq: number;
  delta: string;
}

export interface TurnFinishedEvent {
  conversationId: string;
  turnId: string;
  requestId: string;
  status: TerminalTurnStatus;
  turn: TurnDto;
}

export interface ConversationChangedEvent {
  conversationId: string;
  changeType: ConversationChangeType;
  title?: string;
  lastActivityAt?: string;
}

export interface ClientToServerEvents {
  'chat:send': (
    payload: {
      conversationId: string;
      requestId: string;
      text: string;
      retryOf?: string;
    },
    ack: (response: SocketAckResult<TurnDto>) => void,
  ) => void;
  'chat:stop': (
    payload: { conversationId: string; turnId: string },
    ack: (response: SocketAckResult<TurnDto>) => void,
  ) => void;
}

export interface ServerToClientEvents {
  'turn:started': (event: TurnStartedEvent) => void;
  'turn:delta': (event: TurnDeltaEvent) => void;
  'turn:finished': (event: TurnFinishedEvent) => void;
  'conversation:changed': (event: ConversationChangedEvent) => void;
}

export function getSafeErrorCopy(code: ErrorCode, retryAfterSeconds?: number | null): string {
  switch (code) {
    case 'RATE_LIMITED':
    case 'PROJECT_BUDGET_EXCEEDED':
    case 'PROVIDER_QUOTA_EXCEEDED':
      if (typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0) {
        return `Kairo has reached its current limit. Try again in ${retryAfterSeconds} seconds.`;
      }
      return 'Kairo has reached its current limit. Please wait a moment and try again.';
    case 'FIRST_TEXT_TIMEOUT':
    case 'PROVIDER_TIMEOUT':
    case 'STREAM_INTERRUPTED':
      return 'The connection ended before the reply finished. You can retry.';
    case 'OUTPUT_TRUNCATED':
      return 'The reply reached its maximum length before finishing. You can ask to continue.';
    case 'EMPTY_RESPONSE':
      return 'Kairo did not return any visible text for that prompt. You can retry.';
    case 'SAFETY_BLOCKED':
      return 'That prompt or reply was blocked by safety filters. Try rephrasing your request.';
    case 'PROVIDER_UNAVAILABLE':
      return 'AI replies are unavailable right now.';
    case 'PERSISTENCE_FAILED':
      return 'The reply could not be saved. Refresh to check the latest saved message.';
    case 'CHAT_BUSY':
      return 'Wait for the current reply to finish or stop it before sending another message.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'That message ID was already used for a different request.';
    case 'INVALID_CREDENTIALS':
      return 'Email or password did not match.';
    case 'EMAIL_TAKEN':
      return 'An account with this email already exists.';
    case 'UNAUTHENTICATED':
      return 'Please sign in to continue.';
    case 'FORBIDDEN':
      return 'You do not have permission to access this resource.';
    case 'NOT_FOUND':
      return 'This item could not be found.';
    case 'CSRF_FAILED':
      return 'Request origin verification failed. Reload the page and try again.';
    case 'DEPENDENCY_UNAVAILABLE':
      return 'A required service is temporarily unavailable. Please try again shortly.';
    case 'INVALID_TICKET':
      return 'Realtime session ticket expired. Reconnecting…';
    case 'MFA_REQUIRED':
      return 'Complete passkey verification to continue.';
    case 'RECENT_AUTH_REQUIRED':
      return 'Confirm your identity again before making this security change.';
    case 'INVALID_TOKEN':
      return 'This link or code is invalid or has expired. Request a new one.';
    case 'COMMON_PASSWORD':
      return 'Choose a less common passphrase that is harder to guess.';
    case 'FACTOR_RETENTION':
      return 'Administrators must keep at least one active passkey enrolled.';
    case 'SESSION_IDLE_EXPIRED':
      return 'Your session expired due to inactivity. Please sign in again.';
    case 'PAYLOAD_TOO_LARGE':
      return 'The request is too large. Shorten your message and try again.';
    case 'UNSUPPORTED_MEDIA_TYPE':
      return 'Requests with a body must use application/json.';
    case 'VALIDATION_ERROR':
      return 'Please check the highlighted fields and try again.';
    case 'BAD_REQUEST':
      return 'The request could not be processed.';
    case 'CONFLICT':
      return 'This action conflicts with the current state.';
    case 'INTERNAL_ERROR':
    default:
      return 'Something went wrong. Please try again.';
  }
}
