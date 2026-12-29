import type { AiRuntimeMode, ChatMode, ErrorCode } from '@kairo/shared';

export interface ContextPair {
  userText: string;
  assistantText: string;
}

export interface AiStreamInput {
  mode: ChatMode;
  systemInstruction: string;
  history: ContextPair[];
  prompt: string;
  maxOutputTokens: number;
  model: string;
}

export type AiTerminalOutcome =
  | { kind: 'completed' }
  | { kind: 'cancelled' }
  | { kind: 'interrupted'; errorCode: ErrorCode }
  | { kind: 'blocked'; errorCode: 'SAFETY_BLOCKED' }
  | { kind: 'failed'; errorCode: ErrorCode; retryAfterSeconds?: number; internalCode?: string };

export type AiStreamEvent =
  { type: 'text'; text: string } | { type: 'terminal'; outcome: AiTerminalOutcome };

export interface AiProvider {
  readonly runtimeMode: AiRuntimeMode;
  readonly model: string;
  streamReply(input: AiStreamInput, signal: AbortSignal): AsyncIterable<AiStreamEvent>;
}
