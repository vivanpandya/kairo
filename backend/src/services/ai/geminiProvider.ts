import { GoogleGenAI } from '@google/genai';
import type { AiProvider, AiStreamEvent, AiStreamInput, AiTerminalOutcome } from './aiProvider.js';
import { formatStatelessPrompt } from './buildContext.js';

export interface GeminiStreamLikeEvent {
  event_type?: string;
  delta?: {
    type?: string;
    text?: string;
  };
  interaction?: {
    status?: string;
    error?: {
      code?: string;
      message?: string;
    };
  };
}

export interface GeminiClientLike {
  interactions: {
    create(params: {
      model: string;
      input: string;
      system_instruction?: string;
      stream: true;
      store: false;
      generation_config?: {
        max_output_tokens?: number;
      };
    }): Promise<AsyncIterable<GeminiStreamLikeEvent>>;
  };
}

function parseRetryAfterSeconds(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as { headers?: unknown; message?: string };
  if (record.headers && typeof record.headers === 'object') {
    const headers = record.headers as Record<string, unknown>;
    const raw = headers['retry-after'] ?? headers['Retry-After'];
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
      return Number.parseInt(raw.trim(), 10);
    }
  }
  return undefined;
}

export function mapGeminiError(error: unknown, aborted: boolean): AiTerminalOutcome {
  if (aborted) {
    return { kind: 'cancelled' };
  }
  const errObj =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const status = typeof errObj.status === 'number' ? errObj.status : undefined;
  const message = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  const name = typeof errObj.name === 'string' ? errObj.name : '';

  if (name === 'AbortError' || message.includes('aborted')) {
    return { kind: 'cancelled' };
  }

  if (
    status === 429 ||
    message.includes('quota') ||
    message.includes('rate limit') ||
    message.includes('resource_exhausted')
  ) {
    return {
      kind: 'failed',
      errorCode: 'PROVIDER_QUOTA_EXCEEDED',
      retryAfterSeconds: parseRetryAfterSeconds(error),
      internalCode: 'UPSTREAM_429',
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    message.includes('api key') ||
    message.includes('permission')
  ) {
    return {
      kind: 'failed',
      errorCode: 'PROVIDER_UNAVAILABLE',
      internalCode: `UPSTREAM_AUTH_OR_MODEL_${status ?? 'ERR'}`,
    };
  }

  if (message.includes('safety') || message.includes('blocked') || message.includes('prohibited')) {
    return {
      kind: 'blocked',
      errorCode: 'SAFETY_BLOCKED',
    };
  }

  if (message.includes('timeout') || name === 'TimeoutError') {
    return {
      kind: 'interrupted',
      errorCode: 'PROVIDER_TIMEOUT',
    };
  }

  return {
    kind: 'failed',
    errorCode: 'PROVIDER_UNAVAILABLE',
    internalCode: status ? `UPSTREAM_${status}` : 'UPSTREAM_ERROR',
  };
}

export class GeminiProvider implements AiProvider {
  public readonly runtimeMode = 'gemini' as const;
  public readonly model: string;
  private readonly client: GeminiClientLike;

  constructor(options: { apiKey?: string; model: string; client?: GeminiClientLike }) {
    this.model = options.model;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!options.apiKey || options.apiKey.trim().length === 0) {
        throw new Error('GEMINI_API_KEY is required to initialize GeminiProvider.');
      }
      const sdk = new GoogleGenAI({ apiKey: options.apiKey });
      this.client = sdk as unknown as GeminiClientLike;
    }
  }

  async *streamReply(input: AiStreamInput, signal: AbortSignal): AsyncIterable<AiStreamEvent> {
    if (signal.aborted) {
      yield { type: 'terminal', outcome: { kind: 'cancelled' } };
      return;
    }

    const promptText = formatStatelessPrompt({
      systemInstruction: input.systemInstruction,
      history: input.history,
      prompt: input.prompt,
      totalCodePoints: input.prompt.length,
    });

    let emittedVisibleText = false;
    let sawTerminalEvent = false;
    let finalOutcome: AiTerminalOutcome | null = null;

    try {
      const stream = await this.client.interactions.create({
        model: input.model || this.model,
        input: promptText,
        system_instruction: input.systemInstruction,
        stream: true,
        store: false,
        generation_config: {
          max_output_tokens: input.maxOutputTokens,
        },
      });

      for await (const event of stream) {
        if (signal.aborted) {
          yield { type: 'terminal', outcome: { kind: 'cancelled' } };
          return;
        }

        // Only forward visible model text deltas; ignore thought summaries/signatures/internal steps.
        if (event.event_type === 'step.delta') {
          if (
            event.delta?.type === 'text' &&
            typeof event.delta.text === 'string' &&
            event.delta.text.length > 0
          ) {
            emittedVisibleText = true;
            yield { type: 'text', text: event.delta.text };
          }
          continue;
        }

        if (event.event_type === 'interaction.completed') {
          sawTerminalEvent = true;
          const status = event.interaction?.status ?? 'completed';
          if (status === 'completed') {
            finalOutcome = emittedVisibleText
              ? { kind: 'completed' }
              : { kind: 'failed', errorCode: 'EMPTY_RESPONSE', internalCode: 'EMPTY_VISIBLE_TEXT' };
          } else if (status === 'incomplete') {
            finalOutcome = { kind: 'interrupted', errorCode: 'OUTPUT_TRUNCATED' };
          } else if (status === 'cancelled') {
            finalOutcome = { kind: 'cancelled' };
          } else if (status === 'failed') {
            const errMsg = (event.interaction?.error?.message ?? '').toLowerCase();
            if (
              errMsg.includes('safety') ||
              errMsg.includes('blocked') ||
              errMsg.includes('prohibited')
            ) {
              finalOutcome = { kind: 'blocked', errorCode: 'SAFETY_BLOCKED' };
            } else if (errMsg.includes('quota') || errMsg.includes('rate')) {
              finalOutcome = {
                kind: 'failed',
                errorCode: 'PROVIDER_QUOTA_EXCEEDED',
                internalCode: 'INTERACTION_QUOTA',
              };
            } else {
              finalOutcome = {
                kind: 'failed',
                errorCode: 'PROVIDER_UNAVAILABLE',
                internalCode: event.interaction?.error?.code ?? 'INTERACTION_FAILED',
              };
            }
          } else {
            finalOutcome = { kind: 'interrupted', errorCode: 'STREAM_INTERRUPTED' };
          }
          break;
        }
      }
    } catch (error) {
      yield { type: 'terminal', outcome: mapGeminiError(error, signal.aborted) };
      return;
    }

    if (signal.aborted) {
      yield { type: 'terminal', outcome: { kind: 'cancelled' } };
      return;
    }

    if (!sawTerminalEvent) {
      yield {
        type: 'terminal',
        outcome: emittedVisibleText
          ? { kind: 'interrupted', errorCode: 'STREAM_INTERRUPTED' }
          : { kind: 'failed', errorCode: 'EMPTY_RESPONSE', internalCode: 'MISSING_TERMINAL_EVENT' },
      };
      return;
    }

    yield {
      type: 'terminal',
      outcome: finalOutcome ?? { kind: 'interrupted', errorCode: 'STREAM_INTERRUPTED' },
    };
  }
}
