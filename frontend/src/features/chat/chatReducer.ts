import type {
  RatingValue,
  TurnDeltaEvent,
  TurnDto,
  TurnFinishedEvent,
  TurnStartedEvent,
} from '@kairo/shared';

export interface ClientTurn extends TurnDto {
  /** Tracks local transport state before the server confirms acceptance. */
  isOptimistic?: boolean;
  /** True when one or more delta sequences were skipped and a final snapshot is needed. */
  needsSnapshot?: boolean;
  /** Last accepted delta sequence number for monotonic ordering. */
  lastSeq: number;
}

export interface ChatState {
  accountId: string | null;
  conversationId: string | null;
  turns: ClientTurn[];
  hasOlder: boolean;
  nextBeforeCursor: string | null;
  isLoadingHistory: boolean;
  isLoadingOlder: boolean;
  isSubmitting: boolean;
  activeTurnId: string | null;
  historyError: string | null;
  noticeText: string | null;
}

export const INITIAL_CHAT_STATE: ChatState = {
  accountId: null,
  conversationId: null,
  turns: [],
  hasOlder: false,
  nextBeforeCursor: null,
  isLoadingHistory: false,
  isLoadingOlder: false,
  isSubmitting: false,
  activeTurnId: null,
  historyError: null,
  noticeText: null,
};

export type ChatAction =
  | { type: 'RESET_FOR_CONVERSATION'; accountId: string | null; conversationId: string | null }
  | { type: 'LOAD_HISTORY_START' }
  | {
      type: 'LOAD_HISTORY_SUCCESS';
      conversationId: string;
      items: TurnDto[];
      nextCursor: string | null;
      activeTurnId: string | null;
    }
  | { type: 'LOAD_HISTORY_ERROR'; message: string }
  | { type: 'LOAD_OLDER_START' }
  | { type: 'LOAD_OLDER_SUCCESS'; items: TurnDto[]; nextCursor: string | null }
  | { type: 'LOAD_OLDER_END' }
  | {
      type: 'OPTIMISTIC_SEND';
      conversationId: string;
      requestId: string;
      userText: string;
      model: string;
      retryOf?: string | null;
    }
  | { type: 'OPTIMISTIC_ROLLBACK'; requestId: string }
  | { type: 'SUBMIT_DONE' }
  | { type: 'TURN_UPSERT'; turn: TurnDto }
  | { type: 'TURN_STARTED'; event: TurnStartedEvent }
  | { type: 'TURN_DELTA'; event: TurnDeltaEvent }
  | { type: 'TURN_FINISHED'; event: TurnFinishedEvent }
  | { type: 'TURN_RATING_SET'; turnId: string; rating: RatingValue | null }
  | { type: 'SET_NOTICE'; text: string | null };

function toClientTurn(turn: TurnDto, existing?: ClientTurn): ClientTurn {
  return {
    ...turn,
    isOptimistic: false,
    needsSnapshot: false,
    lastSeq: existing?.lastSeq ?? 0,
  };
}

function upsertTurnList(turns: ClientTurn[], incoming: TurnDto): ClientTurn[] {
  const idx = turns.findIndex((t) => t.id === incoming.id || t.requestId === incoming.requestId);
  if (idx === -1) {
    return [...turns, toClientTurn(incoming)];
  }
  const existing = turns[idx]!;
  // Never let an older non-terminal snapshot overwrite an already-terminal turn.
  if (existing.status !== 'generating' && incoming.status === 'generating') {
    return turns;
  }
  // Preserve already-streamed live text if an incoming generating snapshot has shorter text.
  const mergedAssistant =
    incoming.status === 'generating' &&
    existing.assistantText.length > incoming.assistantText.length
      ? existing.assistantText
      : incoming.assistantText;
  const next = [...turns];
  next[idx] = {
    ...toClientTurn(incoming, existing),
    assistantText: mergedAssistant,
  };
  return next;
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'RESET_FOR_CONVERSATION':
      return {
        ...INITIAL_CHAT_STATE,
        accountId: action.accountId,
        conversationId: action.conversationId,
        isLoadingHistory: Boolean(action.conversationId),
      };

    case 'LOAD_HISTORY_START':
      return { ...state, isLoadingHistory: true, historyError: null };

    case 'LOAD_HISTORY_SUCCESS': {
      if (state.conversationId !== action.conversationId) return state;
      let merged: ClientTurn[] = [];
      for (const item of action.items) {
        merged = upsertTurnList(merged, item);
      }
      // Keep any in-flight optimistic turns that haven't been returned yet.
      for (const existing of state.turns) {
        if (existing.isOptimistic && !merged.some((t) => t.requestId === existing.requestId)) {
          merged.push(existing);
        }
      }
      return {
        ...state,
        turns: merged,
        hasOlder: action.nextCursor !== null,
        nextBeforeCursor: action.nextCursor,
        activeTurnId: action.activeTurnId,
        isLoadingHistory: false,
        historyError: null,
      };
    }

    case 'LOAD_HISTORY_ERROR':
      return { ...state, isLoadingHistory: false, historyError: action.message };

    case 'LOAD_OLDER_START':
      return { ...state, isLoadingOlder: true };

    case 'LOAD_OLDER_SUCCESS': {
      const existingIds = new Set(state.turns.map((t) => t.id));
      const prepend = action.items
        .filter((item) => !existingIds.has(item.id))
        .map((item) => toClientTurn(item));
      return {
        ...state,
        turns: [...prepend, ...state.turns],
        hasOlder: action.nextCursor !== null,
        nextBeforeCursor: action.nextCursor,
        isLoadingOlder: false,
      };
    }

    case 'LOAD_OLDER_END':
      return { ...state, isLoadingOlder: false };

    case 'OPTIMISTIC_SEND': {
      if (state.conversationId && state.conversationId !== action.conversationId) {
        return state;
      }
      const nowIso = new Date().toISOString();
      const optimistic: ClientTurn = {
        id: `optimistic:${action.requestId}`,
        conversationId: action.conversationId,
        requestId: action.requestId,
        userText: action.userText,
        assistantText: '',
        status: 'generating',
        model: action.model,
        startedAt: nowIso,
        deadlineAt: new Date(Date.now() + 90000).toISOString(),
        finishedAt: null,
        firstTokenMs: null,
        durationMs: null,
        safeErrorCode: null,
        safeErrorMessage: null,
        retryAfterSeconds: null,
        rating: null,
        retryOf: action.retryOf ?? null,
        createdAt: nowIso,
        updatedAt: nowIso,
        isOptimistic: true,
        lastSeq: 0,
      };
      return {
        ...state,
        isSubmitting: true,
        turns: state.turns.some((t) => t.requestId === action.requestId)
          ? state.turns
          : [...state.turns, optimistic],
      };
    }

    case 'OPTIMISTIC_ROLLBACK':
      return {
        ...state,
        isSubmitting: false,
        turns: state.turns.filter((t) => !(t.isOptimistic && t.requestId === action.requestId)),
      };

    case 'SUBMIT_DONE':
      return { ...state, isSubmitting: false };

    case 'TURN_UPSERT': {
      if (state.conversationId !== action.turn.conversationId) return state;
      const turns = upsertTurnList(state.turns, action.turn);
      const activeTurnId =
        action.turn.status === 'generating'
          ? action.turn.id
          : state.activeTurnId === action.turn.id
            ? null
            : state.activeTurnId;
      return { ...state, turns, activeTurnId, isSubmitting: false };
    }

    case 'TURN_STARTED': {
      if (state.conversationId !== action.event.conversationId) return state;
      const turns = upsertTurnList(state.turns, action.event.turn);
      return {
        ...state,
        turns,
        activeTurnId:
          action.event.turn.status === 'generating' ? action.event.turnId : state.activeTurnId,
        isSubmitting: false,
      };
    }

    case 'TURN_DELTA': {
      if (state.conversationId !== action.event.conversationId) return state;
      const idx = state.turns.findIndex(
        (t) => t.id === action.event.turnId || t.requestId === action.event.requestId,
      );
      if (idx === -1) return state;
      const current = state.turns[idx]!;
      // Ignore late chunks after terminal state or duplicate/stale sequences.
      if (current.status !== 'generating') return state;
      if (action.event.seq <= current.lastSeq) return state;

      const missedChunk = current.lastSeq > 0 && action.event.seq > current.lastSeq + 1;
      const next = [...state.turns];
      next[idx] = {
        ...current,
        id: action.event.turnId,
        isOptimistic: false,
        assistantText: missedChunk
          ? current.assistantText
          : current.assistantText + action.event.delta,
        lastSeq: action.event.seq,
        needsSnapshot: current.needsSnapshot || missedChunk,
      };
      return {
        ...state,
        turns: next,
        activeTurnId: action.event.turnId,
      };
    }

    case 'TURN_FINISHED': {
      if (state.conversationId !== action.event.conversationId) return state;
      const turns = upsertTurnList(state.turns, action.event.turn);
      return {
        ...state,
        turns,
        activeTurnId: state.activeTurnId === action.event.turnId ? null : state.activeTurnId,
        isSubmitting: false,
      };
    }

    case 'TURN_RATING_SET':
      return {
        ...state,
        turns: state.turns.map((t) =>
          t.id === action.turnId ? { ...t, rating: action.rating } : t,
        ),
      };

    case 'SET_NOTICE':
      return { ...state, noticeText: action.text };

    default:
      return state;
  }
}
