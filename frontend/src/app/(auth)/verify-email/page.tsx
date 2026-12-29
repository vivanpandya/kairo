'use client';

import { LIMITS, passwordSchema } from '@kairo/shared';
import { CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { verifyEmailAccount } from '@/services/authApi';
import { ApiClientError } from '@/services/httpClient';

export default function VerifyEmailPage() {
  const [token, setToken] = useState<string>('');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Read verification token from URL fragment and scrub it from history immediately.
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.startsWith('#')) {
      const params = new URLSearchParams(hash.slice(1));
      const t = params.get('token');
      if (t) {
        setToken(t);
        window.history.replaceState(null, '', window.location.pathname);
      }
    }
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!token) {
      setError('This verification link is missing or incomplete. Request a new one.');
      return;
    }
    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ??
          `Password must be ${LIMITS.PASSWORD_MIN}–${LIMITS.PASSWORD_MAX} characters.`,
      );
      return;
    }
    setIsSubmitting(true);
    try {
      await verifyEmailAccount({ token, password: parsed.data });
      setDone(true);
      setToken('');
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'This verification link is invalid or has expired.',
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
          Confirm email &amp; set passphrase
        </h1>

        {done ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--success)]/35 bg-[var(--success-bg)] p-3.5 text-sm text-[var(--text-main)]">
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]"
                aria-hidden="true"
              />
              <span>Your email is verified. Sign in with your new passphrase.</span>
            </div>
            <Link
              href="/login"
              className="flex min-h-11 w-full items-center justify-center rounded-xl bg-[var(--accent)] text-sm font-medium text-[var(--accent-ink)]"
            >
              Sign in
            </Link>
          </div>
        ) : (
          <form method="post" onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
            <div>
              <label
                htmlFor="verify-password"
                className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
              >
                Choose a passphrase
              </label>
              <input
                id="verify-password"
                type="password"
                autoComplete="new-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={`At least ${LIMITS.PASSWORD_MIN} characters`}
                className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)]"
              />
              {error ? <p className="mt-1.5 text-xs text-[var(--danger)]">{error}</p> : null}
            </div>
            <Button type="submit" variant="primary" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Verifying…' : 'Verify account'}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
