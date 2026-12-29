import { describe, expect, it } from 'vitest';
import {
  GeminiProvider,
  type GeminiClientLike,
  type GeminiStreamLikeEvent,
} from '../../../backend/src/services/ai/geminiProvider.js';
import type { AiStreamEvent, AiStreamInput } from '../../../backend/src/services/ai/aiProvider.js';

const baseInput: AiStreamInput = {
  mode: 'professional',
  systemInstruction: 'Be concise.',
  history: [{ userText: 'Hi', assistantText: 'Hello!' }],
  prompt: 'What is a stack?',
  maxOutputTokens: 256,
  model: 'gemini-3.5-flash-lite',
};

function makeProvider(
  events: GeminiStreamLikeEvent[],
  captured?: { lastParams?: unknown },
): GeminiProvider {
  const client: GeminiClientLike = {
    interactions: {
      async create(params) {
        if (captured) captured.lastParams = params;
        return (async function* () {
          for (const ev of events) {
            yield ev;
          }
        })();
      },
    },
  };
  return new GeminiProvider({ model: 'gemini-3.5-flash-lite', client });
}

async function collect(provider: GeminiProvider, signal = new AbortController().signal) {
  const out: AiStreamEvent[] = [];
  for await (const ev of provider.streamReply(baseInput, signal)) {
    out.push(ev);
  }
  return out;
}

describe('GeminiProvider adapter', () => {
  it('forwards only visible text deltas and ignores thought/internal events with store=false', async () => {
    const captured: { lastParams?: unknown } = {};
    const provider = makeProvider(
      [
        { event_type: 'interaction.created' },
        { event_type: 'step.delta', delta: { type: 'thought_summary', text: 'HIDDEN' } },
        { event_type: 'step.delta', delta: { type: 'thought_signature', text: 'SIG123' } },
        { event_type: 'step.delta', delta: { type: 'text', text: 'A stack ' } },
        { event_type: 'step.delta', delta: { type: 'text', text: 'is LIFO.' } },
        { event_type: 'interaction.completed', interaction: { status: 'completed' } },
      ],
      captured,
    );

    const events = await collect(provider);
    expect(events).toEqual([
      { type: 'text', text: 'A stack ' },
      { type: 'text', text: 'is LIFO.' },
      { type: 'terminal', outcome: { kind: 'completed' } },
    ]);
    expect((captured.lastParams as { store: boolean }).store).toBe(false);
    expect((captured.lastParams as { stream: boolean }).stream).toBe(true);
  });

  it('maps incomplete status to OUTPUT_TRUNCATED interruption', async () => {
    const provider = makeProvider([
      { event_type: 'step.delta', delta: { type: 'text', text: 'Partial' } },
      { event_type: 'interaction.completed', interaction: { status: 'incomplete' } },
    ]);
    const events = await collect(provider);
    expect(events.at(-1)).toEqual({
      type: 'terminal',
      outcome: { kind: 'interrupted', errorCode: 'OUTPUT_TRUNCATED' },
    });
  });

  it('treats empty completion and missing terminal event distinctly', async () => {
    const emptyProvider = makeProvider([
      { event_type: 'interaction.completed', interaction: { status: 'completed' } },
    ]);
    expect((await collect(emptyProvider)).at(-1)).toMatchObject({
      type: 'terminal',
      outcome: { kind: 'failed', errorCode: 'EMPTY_RESPONSE' },
    });

    const missingEndProvider = makeProvider([
      { event_type: 'step.delta', delta: { type: 'text', text: 'cut off' } },
    ]);
    expect((await collect(missingEndProvider)).at(-1)).toEqual({
      type: 'terminal',
      outcome: { kind: 'interrupted', errorCode: 'STREAM_INTERRUPTED' },
    });
  });

  it('maps quota 429, safety block, auth error, and abort signals', async () => {
    const quotaClient: GeminiClientLike = {
      interactions: {
        async create() {
          throw Object.assign(new Error('Resource exhausted quota'), {
            status: 429,
            headers: { 'retry-after': '18' },
          });
        },
      },
    };
    const quotaRes = await collect(
      new GeminiProvider({ model: 'gemini-3.5-flash-lite', client: quotaClient }),
    );
    expect(quotaRes).toEqual([
      {
        type: 'terminal',
        outcome: {
          kind: 'failed',
          errorCode: 'PROVIDER_QUOTA_EXCEEDED',
          retryAfterSeconds: 18,
          internalCode: 'UPSTREAM_429',
        },
      },
    ]);

    const blockedProvider = makeProvider([
      {
        event_type: 'interaction.completed',
        interaction: { status: 'failed', error: { message: 'Safety policy blocked content' } },
      },
    ]);
    expect((await collect(blockedProvider)).at(-1)).toEqual({
      type: 'terminal',
      outcome: { kind: 'blocked', errorCode: 'SAFETY_BLOCKED' },
    });

    const authClient: GeminiClientLike = {
      interactions: {
        async create() {
          throw Object.assign(new Error('Invalid API key'), { status: 401 });
        },
      },
    };
    expect(
      (
        await collect(new GeminiProvider({ model: 'gemini-3.5-flash-lite', client: authClient }))
      ).at(-1),
    ).toMatchObject({
      type: 'terminal',
      outcome: { kind: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' },
    });

    const controller = new AbortController();
    controller.abort();
    const abortedRes = await collect(makeProvider([]), controller.signal);
    expect(abortedRes).toEqual([{ type: 'terminal', outcome: { kind: 'cancelled' } }]);
  });
});
