import { describe, expect, it } from 'vitest';
import type { TurnDto } from '@kairo/shared';
import { INITIAL_CHAT_STATE, chatReducer } from '@/features/chat/chatReducer';
import { formatDurationMs, getFirstName, groupConversationsByDate } from '@/utils/format';

function makeTurn(overrides: Partial<TurnDto> = {}): TurnDto {
  const now = '2026-12-29T10:00:00.000Z';
  return {
    id: 'turn-1',
    conversationId: 'conv-1',
    requestId: 'req-1',
    userText: 'Hello',
    assistantText: '',
    status: 'generating',
    model: 'kairo-test',
    startedAt: now,
    deadlineAt: '2026-12-29T10:01:30.000Z',
    finishedAt: null,
    firstTokenMs: null,
    durationMs: null,
    safeErrorCode: null,
    safeErrorMessage: null,
    retryAfterSeconds: null,
    rating: null,
    retryOf: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('chatReducer', () => {
  it('handles optimistic send, monotonic deltas, duplicate ignores, and terminal completion', () => {
    let state = chatReducer(INITIAL_CHAT_STATE, {
      type: 'RESET_FOR_CONVERSATION',
      accountId: 'u1',
      conversationId: 'conv-1',
    });

    state = chatReducer(state, {
      type: 'OPTIMISTIC_SEND',
      conversationId: 'conv-1',
      requestId: 'req-1',
      userText: 'Hi',
      model: 'kairo-test',
    });
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]?.isOptimistic).toBe(true);

    state = chatReducer(state, {
      type: 'TURN_STARTED',
      event: { conversationId: 'conv-1', turnId: 'turn-1', requestId: 'req-1', turn: makeTurn() },
    });
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        requestId: 'req-1',
        seq: 1,
        delta: 'He',
      },
    });
    // Duplicate seq 1 must be ignored.
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        requestId: 'req-1',
        seq: 1,
        delta: 'DUP',
      },
    });
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        requestId: 'req-1',
        seq: 2,
        delta: 'llo',
      },
    });
    expect(state.turns[0]?.assistantText).toBe('Hello');

    // Finish turn, then verify late chunk is ignored.
    state = chatReducer(state, {
      type: 'TURN_FINISHED',
      event: {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        requestId: 'req-1',
        status: 'completed',
        turn: makeTurn({ status: 'completed', assistantText: 'Hello world' }),
      },
    });
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        requestId: 'req-1',
        seq: 3,
        delta: 'LATE',
      },
    });
    expect(state.turns[0]?.assistantText).toBe('Hello world');
    expect(state.activeTurnId).toBeNull();
  });

  it('flags missing delta sequences for snapshot reconciliation and ignores foreign chats', () => {
    let state = chatReducer(INITIAL_CHAT_STATE, {
      type: 'RESET_FOR_CONVERSATION',
      accountId: 'u1',
      conversationId: 'conv-1',
    });
    state = chatReducer(state, {
      type: 'TURN_STARTED',
      event: { conversationId: 'conv-1', turnId: 'turn-1', requestId: 'req-1', turn: makeTurn() },
    });
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: { conversationId: 'conv-1', turnId: 'turn-1', requestId: 'req-1', seq: 1, delta: 'A' },
    });
    state = chatReducer(state, {
      type: 'TURN_DELTA',
      event: { conversationId: 'conv-1', turnId: 'turn-1', requestId: 'req-1', seq: 4, delta: 'D' },
    });
    expect(state.turns[0]?.needsSnapshot).toBe(true);
    expect(state.turns[0]?.assistantText).toBe('A');

    // Foreign conversation event must be ignored completely.
    state = chatReducer(state, {
      type: 'TURN_STARTED',
      event: {
        conversationId: 'conv-other',
        turnId: 'turn-x',
        requestId: 'req-x',
        turn: makeTurn({ id: 'turn-x', conversationId: 'conv-other', requestId: 'req-x' }),
      },
    });
    expect(state.turns).toHaveLength(1);
  });
});

describe('format utilities', () => {
  it('groups conversations by date and formats duration and first names', () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    const grouped = groupConversationsByDate(
      [
        { id: '1', lastActivityAt: '2026-12-29T10:00:00.000Z' },
        { id: '2', lastActivityAt: '2026-12-28T10:00:00.000Z' },
        { id: '3', lastActivityAt: '2026-12-25T10:00:00.000Z' },
        { id: '4', lastActivityAt: '2026-11-01T10:00:00.000Z' },
      ],
      now,
    );
    expect(grouped.map((g) => g.label)).toEqual(['Today', 'Yesterday', 'Previous 7 days', 'Older']);
    expect(getFirstName('  Aarav Mehta ')).toBe('Aarav');
    expect(getFirstName('   ')).toBe('there');
    expect(formatDurationMs(null)).toBe('—');
    expect(formatDurationMs(450)).toBe('450 ms');
    expect(formatDurationMs(1420)).toBe('1.42 s');
  });
});
