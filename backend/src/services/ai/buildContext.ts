import { LIMITS, countCodePoints, type ChatMode } from '@kairo/shared';
import type { ContextPair } from './aiProvider.js';

const MODE_INSTRUCTIONS: Record<ChatMode, string> = {
  casual:
    'You are a warm, concise conversational assistant. Answer naturally using clear everyday language and short paragraphs. Match the language of the user message unless asked to switch.',
  professional:
    'You are a focused, structured technical and workplace assistant. Give accurate, well-organized answers with crisp headings or code blocks when helpful. Match the language of the user message unless asked to switch.',
  creative:
    'You are an imaginative brainstorming and writing partner. Offer vivid, varied, structured ideas while staying practical and concise. Match the language of the user message unless asked to switch.',
};

export function getModeInstruction(mode: ChatMode): string {
  return MODE_INSTRUCTIONS[mode];
}

export interface BuiltPromptContext {
  systemInstruction: string;
  history: ContextPair[];
  prompt: string;
  totalCodePoints: number;
}

/**
 * Selects up to `maxPairs` chronological completed turns and fits them plus
 * the current prompt inside `maxCodePoints`, dropping oldest pairs first.
 */
export function buildBoundedContext(options: {
  mode: ChatMode;
  completedTurnsNewestFirst: ContextPair[];
  currentPrompt: string;
  maxPairs?: number;
  maxCodePoints?: number;
}): BuiltPromptContext {
  const maxPairs = options.maxPairs ?? LIMITS.CONTEXT_MAX_PAIRS;
  const maxCodePoints = options.maxCodePoints ?? LIMITS.CONTEXT_MAX_CODE_POINTS;

  const recentChronological = options.completedTurnsNewestFirst.slice(0, maxPairs).reverse();
  const promptPoints = countCodePoints(options.currentPrompt);
  const selected: ContextPair[] = [];
  let running = promptPoints;

  // Walk newest -> oldest so we keep the most relevant recent pairs under budget.
  for (let i = recentChronological.length - 1; i >= 0; i -= 1) {
    const pair = recentChronological[i];
    if (!pair) continue;
    const pairPoints = countCodePoints(pair.userText) + countCodePoints(pair.assistantText);
    if (running + pairPoints > maxCodePoints) {
      break;
    }
    selected.unshift(pair);
    running += pairPoints;
  }

  return {
    systemInstruction: getModeInstruction(options.mode),
    history: selected,
    prompt: options.currentPrompt,
    totalCodePoints: running,
  };
}

/**
 * Formats conversation history and current question as an explicit plain-text
 * multi-turn transcript for stateless Interactions API calls (`store: false`).
 */
export function formatStatelessPrompt(context: BuiltPromptContext): string {
  if (context.history.length === 0) {
    return context.prompt;
  }
  const lines: string[] = ['Conversation history (for context only):'];
  for (const pair of context.history) {
    lines.push(`User: ${pair.userText}`);
    lines.push(`Assistant: ${pair.assistantText}`);
  }
  lines.push('');
  lines.push(`Current user message:\n${context.prompt}`);
  return lines.join('\n');
}
