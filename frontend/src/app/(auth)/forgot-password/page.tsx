'use client';

import { emailSchema } from '@kairo/shared';
import { CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { requestPasswordReset } from '@/services/authApi';
import { ApiClientError } from '@/services/httpClient';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid email address.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await requestPasswordReset(parsed.data);
      setSubmittedMessage(res.message);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Could not submit your request right now. Please try again.',
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="app-viewport flex items-center justify-center bg-[var(--canvas)] px-5 py-8">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-6">
        <div className="flex items-center gap-2.5">
          <KairoHalo size={32} state="static" />
          <span className="text-base font-semibold text-[var(--text-main)]">Kairo</span>
        </div>
        <h1 className="mt-5 text-xl font-semibold tracking-tight text-[var(--text-main)]">
          Reset your passphrase
        </h1>
        <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
          Enter your email and we will send a single-use reset link if an eligible account exists.
        </p>

        {submittedMessage ? (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[var(--success)]/35 bg-[var(--success-bg)] p-3.5 text-sm text-[var(--text-main)]">
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]"
              aria-hidden="true"
            />
            <span>{submittedMessage}</span>
          </div>
        ) : (
          <form method="post" onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
            <div>
              <label
                htmlFor="forgot-email"
                className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
              >
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="username"
                spellCheck={false}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)]"
                placeholder="you@example.com"
              />
              {error ? <p className="mt-1.5 text-xs text-[var(--danger)]">{error}</p> : null}
            </div>
            <Button type="submit" variant="primary" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Sending…' : 'Send reset link'}
            </Button>
          </form>
        )}

        <p className="mt-5 text-center text-sm text-[var(--text-secondary)]">
          <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
