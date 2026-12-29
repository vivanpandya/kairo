import { describe, expect, it } from 'vitest';
import { DemoProvider } from '../../../backend/src/services/ai/demoProvider.js';
import type { AiStreamEvent } from '../../../backend/src/services/ai/aiProvider.js';

async function collectDemo(prompt: string, historyLen = 0, abortAfter = Infinity) {
  const provider = new DemoProvider();
  const controller = new AbortController();
  const events: AiStreamEvent[] = [];
  let count = 0;
  for await (const ev of provider.streamReply(
    {
      mode: 'professional',
      systemInstruction: 'sys',
      history: Array.from({ length: historyLen }, (_, i) => ({
        userText: `u${i}`,
        assistantText: `a${i}`,
      })),
      prompt,
      maxOutputTokens: 256,
      model: provider.model,
    },
    controller.signal,
  )) {
    events.push(ev);
    if (ev.type === 'text') {
      count += 1;
      if (count >= abortAfter) controller.abort();
    }
  }
  return events;
}

describe('DemoProvider', () => {
  it('streams labeled simulated replies for books, TypeScript follow-up, and general prompts', async () => {
    const stackEvents = await collectDemo('Explain a stack using three books');
    const stackText = stackEvents
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join('');
    expect(stackText).toContain('LIFO');
    expect(stackText).toContain('Demo mode');
    expect(stackEvents.at(-1)).toEqual({ type: 'terminal', outcome: { kind: 'completed' } });

    const tsEvents = await collectDemo('Now show it in TypeScript', 1);
    const tsText = tsEvents
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join('');
    expect(tsText).toContain('class Stack<T>');

    const followUp = await collectDemo('Tell me more', 2);
    expect(
      followUp
        .filter((e) => e.type === 'text')
        .map((e) => e.text)
        .join(''),
    ).toContain('earlier 2 turn(s)');

    const general = await collectDemo('Random question');
    expect(
      general
        .filter((e) => e.type === 'text')
        .map((e) => e.text)
        .join(''),
    ).toContain('Random question');
  });

  it('supports controlled failure, quota, block, and abort states', async () => {
    expect((await collectDemo('/demo-fail')).at(-1)).toMatchObject({
      type: 'terminal',
      outcome: { kind: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' },
    });
    expect((await collectDemo('/demo-quota')).at(-1)).toMatchObject({
      type: 'terminal',
      outcome: { kind: 'failed', errorCode: 'PROVIDER_QUOTA_EXCEEDED', retryAfterSeconds: 24 },
    });
    expect((await collectDemo('/demo-block')).at(-1)).toEqual({
      type: 'terminal',
      outcome: { kind: 'blocked', errorCode: 'SAFETY_BLOCKED' },
    });
    expect((await collectDemo('Explain a stack using three books', 0, 2)).at(-1)).toEqual({
      type: 'terminal',
      outcome: { kind: 'cancelled' },
    });
  });
});
