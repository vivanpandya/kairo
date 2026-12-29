import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { detectPotentialSecret, loginRequestSchema, passwordSchema } from '@kairo/shared';
import { Composer } from '../../../frontend/src/features/chat/Composer';
import { isSafeHref, sanitizeHljsHtml } from '../../../frontend/src/features/chat/MarkdownMessage';

describe('safe user-facing inputs', () => {
  it('allows only absolute HTTP(S) links without embedded account details', () => {
    expect(isSafeHref('https://docs.example/guide')).toBe(true);
    for (const href of [
      'mailto:a@example.com',
      'https://person@example.com',
      '/settings',
      '//example.com',
      'javascript:alert(1)',
      undefined,
    ]) {
      expect(isSafeHref(href)).toBe(false);
    }
  });

  it('sanitizes highlight.js HTML to allow only hljs-* span classes', () => {
    const clean = sanitizeHljsHtml('<span class="hljs-keyword">const</span> x = 1;');
    expect(clean).toBe('<span class="hljs-keyword">const</span> x = 1;');

    const hostile = sanitizeHljsHtml(
      '<img src=x onerror=alert(1)><script>alert(2)</script><span class="evil hljs-string" onclick="x">hi</span>',
    );
    expect(hostile).not.toContain('<img');
    expect(hostile).not.toContain('<script');
    expect(hostile).not.toContain('onclick');
    expect(hostile).not.toContain('evil');
    expect(hostile).toContain('<span class="hljs-string">hi</span>');
  });

  it('counts code points, supports pasted spaces, bounds length, and blocks common passwords', () => {
    expect(passwordSchema.safeParse('😀'.repeat(14)).success).toBe(false);
    expect(passwordSchema.safeParse('😀'.repeat(15)).success).toBe(true);
    expect(passwordSchema.safeParse(' '.repeat(15)).success).toBe(false);
    expect(passwordSchema.safeParse('😀'.repeat(128)).success).toBe(true);
    expect(passwordSchema.safeParse('😀'.repeat(129)).success).toBe(false);
    expect(passwordSchema.safeParse('password12345678').success).toBe(false);
    expect(passwordSchema.parse('  a passphrase with spaces  ')).toBe(
      '  a passphrase with spaces  ',
    );
  });

  it('preserves login for existing shorter passphrases', () => {
    expect(
      loginRequestSchema.safeParse({ email: 'demo@example.com', password: 'old password' }).success,
    ).toBe(true);
  });

  it('detects common leaked secret formats locally', () => {
    expect(detectPotentialSecret('Here is a normal question about sorting.')).toBeNull();
    expect(detectPotentialSecret('-----BEGIN RSA PRIVATE KEY-----\nabc')?.kind).toBe('private-key');
    expect(detectPotentialSecret('AIzaSyD' + 'a'.repeat(32))?.kind).toBe('google-api-key');
    expect(detectPotentialSecret('sk-' + 'a1b2'.repeat(8))?.kind).toBe('api-key');
    expect(detectPotentialSecret('ghp_' + 'x'.repeat(36))?.kind).toBe('github-token');
    expect(detectPotentialSecret('AKIAIOSFODNN7EXAMPLE')?.kind).toBe('aws-key');
    expect(detectPotentialSecret('mongodb+srv://admin:secret@cluster.example.com/db')?.kind).toBe(
      'db-uri',
    );
    expect(detectPotentialSecret('Bearer ' + 'eyJhbGciOiJIUzI1NiJ9'.repeat(2))?.kind).toBe(
      'bearer-token',
    );
  });

  it('warns in Composer and blocks Enter until Send anyway is clicked', () => {
    const onSend = vi.fn();
    const secretText = `Here is my key: sk-${'a1b2'.repeat(8)}`;
    render(
      <Composer
        value={secretText}
        onChange={vi.fn()}
        onSend={onSend}
        onStop={vi.fn()}
        isGenerating={false}
        isSubmitting={false}
        cooldownSeconds={0}
        assistantName="Kairo"
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/API secret key/i);
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
