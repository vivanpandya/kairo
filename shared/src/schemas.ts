import { z } from 'zod';
import { ANALYTICS_DAYS_OPTIONS, CHAT_MODES, LIMITS, RATING_VALUES, THEMES } from './constants.js';

export function countCodePoints(text: string): number {
  let count = 0;
  for (const _char of text) {
    count += 1;
  }
  return count;
}

export function truncateCodePoints(text: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return '';
  let count = 0;
  let endIndex = 0;
  for (const char of text) {
    if (count >= maxCodePoints) break;
    endIndex += char.length;
    count += 1;
  }
  return text.slice(0, endIndex);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function deriveConversationTitle(firstPrompt: string): string {
  const lines = firstPrompt.split(/\r?\n/);
  const firstMeaningful =
    lines.map((line) => line.replace(/^[#>*`\s-]+/, '').trim()).find((line) => line.length > 0) ??
    'New chat';
  const collapsed = firstMeaningful.replace(/\s+/g, ' ');
  if (countCodePoints(collapsed) <= LIMITS.TITLE_MAX) {
    return collapsed;
  }
  return `${truncateCodePoints(collapsed, LIMITS.TITLE_MAX - 1).trimEnd()}…`;
}

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid identifier.');

export const uuidSchema = z.string().uuid('Must be a valid UUID.');

export const emailSchema = z
  .string()
  .max(LIMITS.EMAIL_MAX, `Email must be at most ${LIMITS.EMAIL_MAX} characters.`)
  .transform((value) => normalizeEmail(value))
  .pipe(z.string().email('Enter a valid email address.'));

export const displayNameSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(LIMITS.DISPLAY_NAME_MIN, 'Display name is required.')
      .max(
        LIMITS.DISPLAY_NAME_MAX,
        `Display name must be at most ${LIMITS.DISPLAY_NAME_MAX} characters.`,
      ),
  );

// Passphrases are intentionally NOT trimmed or truncated.
export const passwordSchema = z
  .string()
  .min(LIMITS.PASSWORD_MIN, `Password must be at least ${LIMITS.PASSWORD_MIN} characters.`)
  .max(LIMITS.PASSWORD_MAX, `Password must be at most ${LIMITS.PASSWORD_MAX} characters.`);

export const assistantNameSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(LIMITS.ASSISTANT_NAME_MIN, 'Assistant name is required.')
      .max(
        LIMITS.ASSISTANT_NAME_MAX,
        `Assistant name must be at most ${LIMITS.ASSISTANT_NAME_MAX} characters.`,
      ),
  );

export const titleSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(LIMITS.TITLE_MIN, 'Title is required.')
      .max(LIMITS.TITLE_MAX, `Title must be at most ${LIMITS.TITLE_MAX} characters.`),
  );

// Preserve meaningful indentation; reject whitespace-only input.
export const promptTextSchema = z
  .string()
  .refine((value) => value.trim().length > 0, {
    message: 'Enter a message before sending.',
  })
  .refine((value) => countCodePoints(value) <= LIMITS.PROMPT_MAX_CODE_POINTS, {
    message: `Message must be at most ${LIMITS.PROMPT_MAX_CODE_POINTS.toLocaleString()} characters.`,
  });

export const registerRequestSchema = z
  .object({
    displayName: displayNameSchema,
    email: emailSchema,
    password: passwordSchema,
  })
  .strict();

export const loginRequestSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required.').max(LIMITS.PASSWORD_MAX),
  })
  .strict();

export const preferencesPatchSchema = z
  .object({
    theme: z.enum(THEMES).optional(),
    assistantName: assistantNameSchema.optional(),
    defaultMode: z.enum(CHAT_MODES).optional(),
    reduceMotion: z.boolean().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Provide at least one preference to update.',
  });

export const createConversationSchema = z
  .object({
    clientCreateId: uuidSchema,
    mode: z.enum(CHAT_MODES),
    title: titleSchema.optional(),
  })
  .strict();

export const renameConversationSchema = z
  .object({
    title: titleSchema,
  })
  .strict();

export const listConversationsQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(LIMITS.PAGE_MAX)
      .default(LIMITS.CONVERSATIONS_PAGE_DEFAULT),
    q: z.string().max(LIMITS.SEARCH_QUERY_MAX).optional(),
  })
  .strict();

export const listTurnsQuerySchema = z
  .object({
    before: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(LIMITS.PAGE_MAX).default(LIMITS.TURNS_PAGE_DEFAULT),
  })
  .strict();

export const sendTurnBodySchema = z
  .object({
    requestId: uuidSchema,
    text: promptTextSchema,
    retryOf: objectIdSchema.optional(),
  })
  .strict();

export const socketSendCommandSchema = z
  .object({
    conversationId: objectIdSchema,
    requestId: uuidSchema,
    text: promptTextSchema,
    retryOf: objectIdSchema.optional(),
  })
  .strict();

export const socketStopCommandSchema = z
  .object({
    conversationId: objectIdSchema,
    turnId: objectIdSchema,
  })
  .strict();

export const ratingBodySchema = z
  .object({
    rating: z.enum(RATING_VALUES).nullable(),
  })
  .strict();

export const adminAnalyticsQuerySchema = z
  .object({
    days: z.coerce
      .number()
      .int()
      .refine((v): v is 7 | 30 => (ANALYTICS_DAYS_OPTIONS as readonly number[]).includes(v), {
        message: 'Days must be 7 or 30.',
      })
      .default(7),
  })
  .strict();
