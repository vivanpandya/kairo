'use client';

import {
  LIMITS,
  displayNameSchema,
  emailSchema,
  passwordSchema,
  type LoginMfaChallengeDto,
} from '@kairo/shared';
import { startAuthentication } from '@simplewebauthn/browser';
import { AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { isMfaChallenge, useSession } from '@/features/auth/AuthProvider';
import {
  redeemRecoveryCode,
  requestVerifiedRegistration,
  resendVerificationEmail,
  verifyLoginPasskey,
} from '@/services/authApi';
import { ApiClientError } from '@/services/httpClient';

interface AuthFormProps {
  mode: 'login' | 'register';
}

export function AuthForm({ mode }: AuthFormProps) {
  const isRegister = mode === 'register';
  const router = useRouter();
  const { status, authFlow, login, register, completeSession } = useSession();
  const isVerifiedRegister = isRegister && authFlow === 'verified';

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [verifiedMessage, setVerifiedMessage] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);

  // MFA challenge state after password step when passkeys are enrolled.
  const [mfaChallenge, setMfaChallenge] = useState<LoginMfaChallengeDto | null>(null);
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');

  useEffect(() => {
    if (status === 'authenticated') {
      router.replace('/chat');
    }
  }, [status, router]);

  async function handlePasskeyVerify() {
    if (!mfaChallenge) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const assertion = await startAuthentication({
        optionsJSON: mfaChallenge.options as unknown as Parameters<
          typeof startAuthentication
        >[0]['optionsJSON'],
      });
      const session = await verifyLoginPasskey({
        challengeId: mfaChallenge.challengeId,
        response: assertion as unknown as Record<string, unknown>,
      });
      completeSession(session);
      router.replace('/chat');
    } catch (err) {
      setFormError(
        err instanceof ApiClientError
          ? err.message
          : 'Passkey verification was cancelled or failed. Try again or use a recovery code.',
      );
      setIsSubmitting(false);
    }
  }

  async function handleRecoverySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mfaChallenge) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const session = await redeemRecoveryCode({
        challengeId: mfaChallenge.challengeId,
        code: recoveryCode.trim().toUpperCase(),
      });
      completeSession(session);
      router.replace('/settings');
    } catch (err) {
      setFormError(
        err instanceof ApiClientError ? err.message : 'That recovery code could not be verified.',
      );
      setIsSubmitting(false);
    }
  }

  async function handleResendVerification() {
    if (isResending || !email.trim()) return;
    setIsResending(true);
    setFormError(null);
    try {
      const res = await resendVerificationEmail(email.trim());
      setVerifiedMessage(res.message);
    } catch (error) {
      setFormError(
        error instanceof ApiClientError
          ? error.message
          : 'Could not resend verification email right now.',
      );
    } finally {
      setIsResending(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const nextFieldErrors: Record<string, string> = {};

    if (isRegister) {
      const nameRes = displayNameSchema.safeParse(displayName);
      if (!nameRes.success) {
        nextFieldErrors.displayName = nameRes.error.issues[0]?.message ?? 'Enter your name.';
      }
    }

    const emailRes = emailSchema.safeParse(email);
    if (!emailRes.success) {
      nextFieldErrors.email = emailRes.error.issues[0]?.message ?? 'Enter a valid email address.';
    }

    if (isRegister && !isVerifiedRegister) {
      const pwRes = passwordSchema.safeParse(password);
      if (!pwRes.success) {
        nextFieldErrors.password =
          pwRes.error.issues[0]?.message ??
          `Password must be between ${LIMITS.PASSWORD_MIN} and ${LIMITS.PASSWORD_MAX} characters.`;
      }
    } else if (!isRegister && password.length === 0) {
      nextFieldErrors.password = 'Password is required.';
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    try {
      if (isVerifiedRegister) {
        const res = await requestVerifiedRegistration({
          displayName: displayName.trim(),
          email: email.trim(),
        });
        setVerifiedMessage(res.message);
        setIsSubmitting(false);
      } else if (isRegister) {
        await register({
          displayName: displayName.trim(),
          email: email.trim(),
          password,
        });
        router.replace('/chat');
      } else {
        const result = await login({
          email: email.trim(),
          password,
        });
        if (isMfaChallenge(result)) {
          setMfaChallenge(result);
          setIsSubmitting(false);
          return;
        }
        router.replace('/chat');
      }
    } catch (error) {
      if (error instanceof ApiClientError) {
        setFormError(error.message);
        if (error.error.fields) {
          const mapped: Record<string, string> = {};
          for (const field of error.error.fields) {
            mapped[field.field] = field.message;
          }
          setFieldErrors(mapped);
        }
      } else {
        setFormError('Could not reach Kairo right now. Please try again.');
      }
      setIsSubmitting(false);
    }
  }

  return (
    <main className="app-viewport grid bg-[var(--canvas)] lg:grid-cols-[1.08fr_0.92fr]">
      {/* Left signature artwork column */}
      <section className="hidden flex-col justify-between border-r border-[var(--border-subtle)] bg-[var(--panel)] p-12 lg:flex">
        <div className="flex items-center gap-3">
          <KairoHalo size={34} state="static" />
          <span className="text-lg font-semibold tracking-tight text-[var(--text-main)]">
            Kairo
          </span>
        </div>

        <div className="flex flex-col items-start gap-6">
          <KairoHalo size={132} state="idle" />
          <h1 className="max-w-md text-[clamp(2rem,3.5vw,3.1rem)] font-semibold leading-[1.1] tracking-tight text-[var(--text-main)]">
            A calm, real-time space to think with Gemini.
          </h1>
          <p className="max-w-md text-base leading-relaxed text-[var(--text-secondary)]">
            Stream responses token by token, pick up past conversations where you left off, and keep
            your workspace focused.
          </p>
        </div>

        <p className="text-xs text-[var(--text-muted)]">
          Protected sessions · Persistent history · Live streaming
        </p>
      </section>

      {/* Right compact auth form */}
      <section className="flex flex-col items-center justify-center px-5 py-8 sm:px-8">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <KairoHalo size={38} state="idle" />
            <div>
              <p className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Kairo</p>
              <p className="text-xs text-[var(--text-secondary)]">Real-time AI workspace</p>
            </div>
          </div>

          {mfaChallenge ? (
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-main)]">
                Verify your identity
              </h2>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                {useRecoveryMode
                  ? 'Enter one single-use recovery code. You will be prompted to enroll a new passkey.'
                  : 'Confirm with your passkey to finish signing in.'}
              </p>

              {formError ? (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--text-main)]"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                    aria-hidden="true"
                  />
                  <span>{formError}</span>
                </div>
              ) : null}

              {useRecoveryMode ? (
                <form method="post" onSubmit={handleRecoverySubmit} className="mt-6 space-y-4">
                  <div>
                    <label
                      htmlFor="recovery-code"
                      className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
                    >
                      Recovery code
                    </label>
                    <input
                      id="recovery-code"
                      type="text"
                      required
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      placeholder="XXXX-XXXX-XXXX"
                      className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 font-mono text-sm uppercase tracking-wider text-[var(--text-main)] focus:border-[var(--accent)]"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full"
                    disabled={isSubmitting}
                  >
                    {isSubmitting ? 'Verifying…' : 'Use recovery code'}
                  </Button>
                </form>
              ) : (
                <div className="mt-6 space-y-3">
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    disabled={isSubmitting}
                    onClick={() => void handlePasskeyVerify()}
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    {isSubmitting ? 'Waiting for authenticator…' : 'Verify with passkey'}
                  </Button>
                </div>
              )}

              <div className="mt-5 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setUseRecoveryMode((prev) => !prev);
                  }}
                  className="cursor-pointer font-medium text-[var(--accent)] hover:underline"
                >
                  {useRecoveryMode ? 'Use a passkey instead' : 'Use a recovery code'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMfaChallenge(null);
                    setUseRecoveryMode(false);
                    setFormError(null);
                  }}
                  className="cursor-pointer hover:text-[var(--text-main)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : verifiedMessage ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-[var(--success)]/40 bg-[var(--success-bg)] px-4 py-3 text-sm text-[var(--text-main)]">
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]"
                  aria-hidden="true"
                />
                <span>{verifiedMessage}</span>
              </div>
              {formError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--text-main)]"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                    aria-hidden="true"
                  />
                  <span>{formError}</span>
                </div>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                disabled={isResending}
                onClick={() => void handleResendVerification()}
              >
                {isResending ? 'Sending…' : 'Resend verification link'}
              </Button>
              <p className="text-center text-sm text-[var(--text-secondary)]">
                <Link href="/login" className="font-medium text-[var(--accent)] hover:underline">
                  Return to sign in
                </Link>
              </p>
            </div>
          ) : (
            <>
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-main)]">
                {isRegister ? 'Create your account' : 'Welcome back'}
              </h2>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                {isVerifiedRegister
                  ? 'We will email you a verification link to set your passphrase.'
                  : isRegister
                    ? 'Start saving conversations and preferences.'
                    : 'Sign in to continue your conversations.'}
              </p>

              {formError ? (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--text-main)]"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                    aria-hidden="true"
                  />
                  <span>{formError}</span>
                </div>
              ) : null}

              <form method="post" onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
                {isRegister ? (
                  <div>
                    <label
                      htmlFor="display-name"
                      className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
                    >
                      Full name
                    </label>
                    <input
                      id="display-name"
                      name="name"
                      type="text"
                      autoComplete="name"
                      enterKeyHint="next"
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      aria-invalid={Boolean(fieldErrors.displayName)}
                      aria-describedby={fieldErrors.displayName ? 'display-name-error' : undefined}
                      className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                      placeholder="Aarav Mehta"
                    />
                    {fieldErrors.displayName ? (
                      <p id="display-name-error" className="mt-1.5 text-xs text-[var(--danger)]">
                        {fieldErrors.displayName}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor="email"
                    className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
                  >
                    Email
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    spellCheck={false}
                    enterKeyHint={isVerifiedRegister ? 'done' : 'next'}
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    aria-invalid={Boolean(fieldErrors.email)}
                    aria-describedby={fieldErrors.email ? 'email-error' : undefined}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                    placeholder="you@example.com"
                  />
                  {fieldErrors.email ? (
                    <p id="email-error" className="mt-1.5 text-xs text-[var(--danger)]">
                      {fieldErrors.email}
                    </p>
                  ) : null}
                </div>

                {!isVerifiedRegister ? (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label
                        htmlFor="password"
                        className="block text-sm font-medium text-[var(--text-main)]"
                      >
                        Password
                      </label>
                      {!isRegister ? (
                        <Link
                          href="/forgot-password"
                          className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                          Forgot password?
                        </Link>
                      ) : null}
                    </div>
                    <div className="relative">
                      <input
                        id="password"
                        name="password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={isRegister ? 'new-password' : 'current-password'}
                        enterKeyHint="done"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        aria-invalid={Boolean(fieldErrors.password)}
                        aria-describedby={
                          fieldErrors.password
                            ? 'password-error'
                            : isRegister
                              ? 'password-hint'
                              : undefined
                        }
                        className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] pr-12 pl-3.5 text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
                        placeholder={
                          isRegister
                            ? `At least ${LIMITS.PASSWORD_MIN} characters`
                            : 'Enter your password'
                        }
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                        className="absolute top-1/2 right-1.5 inline-flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {fieldErrors.password ? (
                      <p id="password-error" className="mt-1.5 text-xs text-[var(--danger)]">
                        {fieldErrors.password}
                      </p>
                    ) : isRegister ? (
                      <p id="password-hint" className="mt-1.5 text-xs text-[var(--text-muted)]">
                        Use {LIMITS.PASSWORD_MIN}–{LIMITS.PASSWORD_MAX} characters. Passphrases with
                        spaces are welcome.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <Button
                  type="submit"
                  variant="primary"
                  className="mt-2 w-full"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      {isVerifiedRegister
                        ? 'Sending link…'
                        : isRegister
                          ? 'Creating account…'
                          : 'Signing in…'}
                    </>
                  ) : isVerifiedRegister ? (
                    'Continue with email'
                  ) : isRegister ? (
                    'Create account'
                  ) : (
                    'Sign in'
                  )}
                </Button>
              </form>

              <p className="mt-6 text-center text-sm text-[var(--text-secondary)]">
                {isRegister ? 'Already have an account? ' : 'New to Kairo? '}
                <Link
                  href={isRegister ? '/login' : '/register'}
                  className="font-medium text-[var(--accent)] hover:underline"
                >
                  {isRegister ? 'Sign in' : 'Create an account'}
                </Link>
              </p>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
