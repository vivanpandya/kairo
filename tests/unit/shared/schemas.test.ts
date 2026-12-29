import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  countCodePoints,
  deriveConversationTitle,
  getSafeErrorCopy,
  normalizeEmail,
  passwordSchema,
  promptTextSchema,
  truncateCodePoints,
} from '@kairo/shared';

describe('@kairo/shared helpers and schemas', () => {
  it('counts and truncates Unicode code points accurately including emoji and Gujarati', () => {
    const emoji = '🚀😀';
    expect(countCodePoints(emoji)).toBe(2);
    expect(truncateCodePoints(emoji, 1)).toBe('🚀');

    const gujarati = 'નમસ્તે કેમ છો';
    expect(countCodePoints(gujarati)).toBe([...gujarati].length);
    expect(promptTextSchema.safeParse(gujarati).success).toBe(true);
  });

  it('rejects whitespace-only prompts and preserves indentation', () => {
    expect(promptTextSchema.safeParse('   \n\t  ').success).toBe(false);
    const indented = '  const x = 1;\n    return x;';
    const parsed = promptTextSchema.safeParse(indented);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toBe(indented);
    }
  });

  it('enforces exact prompt Unicode code point ceiling', () => {
    const atLimit = '😀'.repeat(LIMITS.PROMPT_MAX_CODE_POINTS);
    const overLimit = '😀'.repeat(LIMITS.PROMPT_MAX_CODE_POINTS + 1);
    expect(promptTextSchema.safeParse(atLimit).success).toBe(true);
    expect(promptTextSchema.safeParse(overLimit).success).toBe(false);
  });

  it('preserves spaces in passphrases without trimming or truncating', () => {
    const passphrase = '  correct horse battery staple  ';
    const parsed = passwordSchema.safeParse(passphrase);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toBe(passphrase);
    }
    expect(passwordSchema.safeParse('short').success).toBe(false);
  });

  it('normalizes email and derives clean truncated conversation titles', () => {
    expect(normalizeEmail('  Alice.Smith@Example.COM ')).toBe('alice.smith@example.com');
    expect(deriveConversationTitle('\n  # Explain a stack\nwith books')).toBe('Explain a stack');
    const longTitle = deriveConversationTitle('a'.repeat(150));
    expect(countCodePoints(longTitle)).toBe(LIMITS.TITLE_MAX);
    expect(longTitle.endsWith('…')).toBe(true);
    expect(deriveConversationTitle('   ')).toBe('New chat');
  });

  it('formats quota countdown copy only when retry delay is provided', () => {
    expect(getSafeErrorCopy('RATE_LIMITED', 24)).toBe(
      'Kairo has reached its current limit. Try again in 24 seconds.',
    );
    expect(getSafeErrorCopy('RATE_LIMITED')).toBe(
      'Kairo has reached its current limit. Please wait a moment and try again.',
    );
    expect(getSafeErrorCopy('PROVIDER_UNAVAILABLE')).toBe('AI replies are unavailable right now.');
  });
});
