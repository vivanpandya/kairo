import type { AiProvider, AiStreamEvent, AiStreamInput } from './aiProvider.js';

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Deterministic test provider used exclusively when NODE_ENV=test and AI_PROVIDER=test.
 * Supports sentinel prompts for browser E2E checks of errors, cancellation, and markdown safety.
 */
export class DeterministicTestProvider implements AiProvider {
  public readonly runtimeMode = 'test' as const;
  public readonly model = 'kairo-test-deterministic';

  async *streamReply(input: AiStreamInput, signal: AbortSignal): AsyncIterable<AiStreamEvent> {
    const lower = input.prompt.trim().toLowerCase();

    if (lower.includes('[test:quota]')) {
      yield {
        type: 'terminal',
        outcome: {
          kind: 'failed',
          errorCode: 'PROVIDER_QUOTA_EXCEEDED',
          retryAfterSeconds: 24,
          internalCode: 'TEST_QUOTA',
        },
      };
      return;
    }

    if (lower.includes('[test:fail]')) {
      yield {
        type: 'terminal',
        outcome: {
          kind: 'failed',
          errorCode: 'PROVIDER_UNAVAILABLE',
          internalCode: 'TEST_FAIL',
        },
      };
      return;
    }

    if (lower.includes('[test:block]')) {
      yield { type: 'terminal', outcome: { kind: 'blocked', errorCode: 'SAFETY_BLOCKED' } };
      return;
    }

    if (lower.includes('[test:slow]')) {
      for (let i = 1; i <= 25; i += 1) {
        try {
          await waitWithAbort(200, signal);
        } catch {
          yield { type: 'terminal', outcome: { kind: 'cancelled' } };
          return;
        }
        yield { type: 'text', text: `Slow chunk ${i}. ` };
      }
      yield { type: 'terminal', outcome: { kind: 'completed' } };
      return;
    }

    if (lower.includes('[test:xss]')) {
      yield {
        type: 'text',
        text: 'Safe output check: <script>window.__xss=1</script> [click](javascript:alert(1)) **bold**',
      };
      yield { type: 'terminal', outcome: { kind: 'completed' } };
      return;
    }

    const contextSummary =
      input.history.length > 0
        ? `Context count: ${input.history.length}. Previous prompt: "${input.history[input.history.length - 1]?.userText.slice(0, 40)}". `
        : '';

    const reply = `${contextSummary}Answer (${input.mode}):\n\nHere is a deterministic reply for: **${input.prompt.slice(0, 80)}**\n\n\`\`\`ts\nexport const ok = true;\n\`\`\``;
    const step = 28;
    for (let i = 0; i < reply.length; i += step) {
      try {
        await waitWithAbort(18, signal);
      } catch {
        yield { type: 'terminal', outcome: { kind: 'cancelled' } };
        return;
      }
      yield { type: 'text', text: reply.slice(i, i + step) };
    }

    yield { type: 'terminal', outcome: { kind: 'completed' } };
  }
}
