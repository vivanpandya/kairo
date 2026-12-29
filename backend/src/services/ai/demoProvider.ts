import type { AiProvider, AiStreamEvent, AiStreamInput } from './aiProvider.js';

function delay(ms: number, signal: AbortSignal): Promise<void> {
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

function buildDemoText(input: AiStreamInput): string {
  const lower = input.prompt.toLowerCase();
  const modeTag =
    input.mode === 'casual' ? 'casual' : input.mode === 'creative' ? 'creative' : 'professional';

  if (lower.includes('stack') && lower.includes('book')) {
    return [
      'Think of a **stack** like three books placed flat on a desk:',
      '',
      '1. Put **Book A** on the desk first.',
      '2. Place **Book B** on top of Book A.',
      '3. Place **Book C** on top of Book B.',
      '',
      'When you pick one up, you take **Book C** first — the *last* one you put down is the *first* one you take off (**LIFO**: Last In, First Out).',
      '',
      '_Demo mode · simulated reply_',
    ].join('\n');
  }

  if (lower.includes('typescript') && input.history.length > 0) {
    return [
      'Here is that same stack concept in **TypeScript**:',
      '',
      '```ts',
      'class Stack<T> {',
      '  private items: T[] = [];',
      '',
      '  push(item: T): void {',
      '    this.items.push(item);',
      '  }',
      '',
      '  pop(): T | undefined {',
      '    return this.items.pop();',
      '  }',
      '',
      '  peek(): T | undefined {',
      '    return this.items.at(-1);',
      '  }',
      '}',
      '',
      'const books = new Stack<string>();',
      "books.push('Book A');",
      "books.push('Book B');",
      "books.push('Book C');",
      'books.pop(); // "Book C" (LIFO)',
      '```',
      '',
      '_Demo mode · simulated reply_',
    ].join('\n');
  }

  if (input.history.length > 0) {
    return [
      `Building on our earlier ${input.history.length} turn(s) in **${modeTag}** mode:`,
      '',
      `You asked: > ${input.prompt.slice(0, 140)}${input.prompt.length > 140 ? '…' : ''}`,
      '',
      '- Key takeaway: context stays scoped to this conversation and is stored in MongoDB.',
      '- Configure `GEMINI_API_KEY` and `AI_PROVIDER=gemini` in `backend/.env` for live Gemini replies.',
      '',
      '_Demo mode · simulated reply_',
    ].join('\n');
  }

  return [
    `Here is a simulated **${modeTag}** response to your prompt:`,
    '',
    '```text',
    input.prompt.slice(0, 180),
    '```',
    '',
    'In local demo mode, Kairo streams deterministic text over Socket.IO and persists the completed turn in MongoDB so you can test refresh, stop, search, rename, ratings, and analytics without spending API quota.',
    '',
    '_Demo mode · simulated reply_',
  ].join('\n');
}

function chunkText(text: string, size = 28): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

export class DemoProvider implements AiProvider {
  public readonly runtimeMode = 'demo' as const;
  public readonly model = 'kairo-demo-local';

  async *streamReply(input: AiStreamInput, signal: AbortSignal): AsyncIterable<AiStreamEvent> {
    const trimmed = input.prompt.trim().toLowerCase();

    if (trimmed === '/demo-fail') {
      try {
        await delay(120, signal);
      } catch {
        yield { type: 'terminal', outcome: { kind: 'cancelled' } };
        return;
      }
      yield {
        type: 'terminal',
        outcome: { kind: 'failed', errorCode: 'PROVIDER_UNAVAILABLE', internalCode: 'DEMO_FAIL' },
      };
      return;
    }

    if (trimmed === '/demo-quota') {
      yield {
        type: 'terminal',
        outcome: {
          kind: 'failed',
          errorCode: 'PROVIDER_QUOTA_EXCEEDED',
          retryAfterSeconds: 24,
          internalCode: 'DEMO_QUOTA',
        },
      };
      return;
    }

    if (trimmed === '/demo-block') {
      yield { type: 'terminal', outcome: { kind: 'blocked', errorCode: 'SAFETY_BLOCKED' } };
      return;
    }

    const fullText = buildDemoText(input);
    const chunks = chunkText(fullText, 24);
    for (const chunk of chunks) {
      if (signal.aborted) {
        yield { type: 'terminal', outcome: { kind: 'cancelled' } };
        return;
      }
      try {
        await delay(28, signal);
      } catch {
        yield { type: 'terminal', outcome: { kind: 'cancelled' } };
        return;
      }
      yield { type: 'text', text: chunk };
    }

    yield { type: 'terminal', outcome: { kind: 'completed' } };
  }
}
