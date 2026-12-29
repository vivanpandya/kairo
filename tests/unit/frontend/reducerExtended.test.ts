import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TurnDto } from '@kairo/shared';
import { INITIAL_CHAT_STATE, chatReducer } from '@/features/chat/chatReducer';
import { copyTextToClipboard, createUuid, formatShortTime } from '@/utils/format';

function turnFixture(overrides: Partial<TurnDto> = {}): TurnDto {
  const now = '2026-12-29T10:00:00.000Z';
  return {
    id: 't1',
    conversationId: 'c1',
    requestId: 'r1',
    userText: 'hi',
    assistantText: 'hello',
    status: 'completed',
    model: 'm',
    startedAt: now,
    deadlineAt: now,
    finishedAt: now,
    firstTokenMs: 10,
    durationMs: 20,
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

describe('chatReducer extended paths and utils', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers history load, error, older prepend, rollback, rating, notice, and terminal protection', () => {
    let state = chatReducer(INITIAL_CHAT_STATE, {
      type: 'RESET_FOR_CONVERSATION',
      accountId: 'u1',
      conversationId: 'c1',
    });
    state = chatReducer(state, { type: 'LOAD_HISTORY_START' });
    state = chatReducer(state, {
      type: 'LOAD_HISTORY_SUCCESS',
      conversationId: 'c1',
      items: [turnFixture({ id: 't2', requestId: 'r2' })],
      nextCursor: 'cursor-1',
      activeTurnId: null,
    });
    expect(state.hasOlder).toBe(true);

    state = chatReducer(state, { type: 'LOAD_OLDER_START' });
    state = chatReducer(state, {
      type: 'LOAD_OLDER_SUCCESS',
      items: [
        turnFixture({ id: 't1', requestId: 'r1' }),
        turnFixture({ id: 't2', requestId: 'r2' }),
      ],
      nextCursor: null,
    });
    expect(state.turns.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(state.hasOlder).toBe(false);

    state = chatReducer(state, { type: 'LOAD_OLDER_END' });
    state = chatReducer(state, { type: 'LOAD_HISTORY_ERROR', message: 'Boom' });
    expect(state.historyError).toBe('Boom');

    // Terminal turn must not regress to generating.
    state = chatReducer(state, {
      type: 'TURN_UPSERT',
      turn: turnFixture({ id: 't2', requestId: 'r2', status: 'generating', assistantText: '' }),
    });
    expect(state.turns.find((t) => t.id === 't2')?.status).toBe('completed');

    state = chatReducer(state, { type: 'TURN_RATING_SET', turnId: 't2', rating: 'up' });
    expect(state.turns.find((t) => t.id === 't2')?.rating).toBe('up');

    state = chatReducer(state, {
      type: 'OPTIMISTIC_SEND',
      conversationId: 'c1',
      requestId: 'r-opt',
      userText: 'draft',
      model: 'm',
    });
    state = chatReducer(state, { type: 'OPTIMISTIC_ROLLBACK', requestId: 'r-opt' });
    expect(state.turns.some((t) => t.requestId === 'r-opt')).toBe(false);

    state = chatReducer(state, { type: 'SET_NOTICE', text: 'Heads up' });
    expect(state.noticeText).toBe('Heads up');
    state = chatReducer(state, { type: 'SUBMIT_DONE' });
    expect(state.isSubmitting).toBe(false);
  });

  it('handles clipboard success/fallback, short time, and UUID creation', async () => {
    expect(formatShortTime('invalid')).toBe('');
    expect(formatShortTime('2026-12-29T10:15:00.000Z').length).toBeGreaterThan(0);
    expect(createUuid()).toMatch(/^[0-9a-f-]{36}$/i);

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    expect(await copyTextToClipboard('hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });
});
