'use client';

import { LIMITS, passwordSchema, type PasskeyDto, type SessionDto } from '@kairo/shared';
import { startRegistration } from '@simplewebauthn/browser';
import { Copy, KeyRound, Laptop, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/features/auth/AuthProvider';
import {
  changePassword,
  getPasskeyRegistrationOptions,
  listActiveSessions,
  listPasskeys,
  regenerateRecoveryCodes,
  removePasskey,
  revokeActiveSession,
  verifyPasskeyRegistration,
} from '@/services/authApi';
import { ApiClientError } from '@/services/httpClient';
import { copyTextToClipboard } from '@/utils/format';

export function SecurityPanel() {
  const { user, mfaVerified, restrictedRecovery, logout, refreshSession } = useSession();
  const { showToast } = useToast();

  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyDto[]>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('My device');
  const [isEnrolling, setIsEnrolling] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwError, setPwError] = useState<string | null>(null);
  const [isChangingPw, setIsChangingPw] = useState(false);

  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [isGeneratingCodes, setIsGeneratingCodes] = useState(false);

  const loadSecurity = useCallback(async () => {
    try {
      const [sRes, pRes] = await Promise.all([listActiveSessions(), listPasskeys()]);
      setSessions(sRes.items);
      setPasskeys(pRes.items);
    } catch {
      // Quietly handle initial load failure; individual actions report errors.
    }
  }, []);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  async function handleRevokeSession(handle: string, isCurrent: boolean) {
    try {
      await revokeActiveSession(handle);
      if (isCurrent) {
        await logout(false);
        return;
      }
      setSessions((prev) => prev.filter((s) => s.handle !== handle));
      showToast('Session revoked.', 'success');
    } catch (err) {
      showToast(err instanceof ApiClientError ? err.message : 'Could not revoke session.', 'error');
    }
  }

  async function handleEnrollPasskey() {
    setIsEnrolling(true);
    try {
      const opts = await getPasskeyRegistrationOptions(passkeyLabel.trim() || 'Passkey');
      const attResp = await startRegistration({
        optionsJSON: opts.options as unknown as Parameters<
          typeof startRegistration
        >[0]['optionsJSON'],
      });
      await verifyPasskeyRegistration({
        challengeId: opts.challengeId,
        label: passkeyLabel.trim() || 'Passkey',
        response: attResp as unknown as Record<string, unknown>,
      });
      showToast('Passkey enrolled.', 'success');
      await refreshSession();
      await loadSecurity();
    } catch (err) {
      showToast(
        err instanceof ApiClientError
          ? err.message
          : 'Passkey setup was cancelled or unavailable in this browser.',
        'error',
      );
    } finally {
      setIsEnrolling(false);
    }
  }

  async function handleRemovePasskey(handle: string) {
    try {
      await removePasskey(handle);
      setPasskeys((prev) => prev.filter((p) => p.handle !== handle));
      showToast('Passkey removed.', 'success');
      await refreshSession();
    } catch (err) {
      showToast(err instanceof ApiClientError ? err.message : 'Could not remove passkey.', 'error');
    }
  }

  async function handleGenerateCodes() {
    setIsGeneratingCodes(true);
    try {
      const result = await regenerateRecoveryCodes();
      setRecoveryCodes(result.codes);
      showToast('New recovery codes generated. Save them now.', 'success');
    } catch (err) {
      showToast(
        err instanceof ApiClientError ? err.message : 'Could not generate recovery codes.',
        'error',
      );
    } finally {
      setIsGeneratingCodes(false);
    }
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPwError(null);
    const parsedNew = passwordSchema.safeParse(newPassword);
    if (!parsedNew.success) {
      setPwError(
        parsedNew.error.issues[0]?.message ??
          `Password must be ${LIMITS.PASSWORD_MIN}–${LIMITS.PASSWORD_MAX} characters.`,
      );
      return;
    }
    setIsChangingPw(true);
    try {
      await changePassword({ currentPassword, newPassword: parsedNew.data });
      showToast('Passphrase updated. Please sign in again.', 'success');
      setCurrentPassword('');
      setNewPassword('');
      await logout(false);
    } catch (err) {
      setPwError(err instanceof ApiClientError ? err.message : 'Could not change passphrase.');
    } finally {
      setIsChangingPw(false);
    }
  }

  return (
    <div className="space-y-6">
      {restrictedRecovery || user?.mfaRecoveryRequired ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning-bg)] p-4 text-sm text-[var(--text-main)]"
        >
          You signed in with a recovery code. Enroll a new passkey below to restore full two-factor
          protection.
        </div>
      ) : null}

      {/* Active sessions */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
        <div className="flex items-center gap-2">
          <Laptop className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[var(--text-main)]">Active sessions</h2>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Manage signed-in devices. Idle sessions expire automatically.
        </p>

        <ul className="mt-4 space-y-2">
          {sessions.length === 0 ? (
            <li className="text-xs text-[var(--text-muted)]">No active session metadata loaded.</li>
          ) : (
            sessions.map((session) => (
              <li
                key={session.handle}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[var(--text-main)]">
                      {session.userAgentLabel}
                    </span>
                    {session.isCurrent ? (
                      <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                        This device
                      </span>
                    ) : null}
                    {session.mfaVerified ? (
                      <span className="rounded-md bg-[var(--success-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                        MFA
                      </span>
                    ) : null}
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    Last active {new Date(session.lastActiveAt).toLocaleString()}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleRevokeSession(session.handle, session.isCurrent)}
                >
                  Revoke
                </Button>
              </li>
            ))
          )}
        </ul>
      </section>

      {/* Passkeys & MFA */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[var(--text-main)]">
            Passkeys &amp; recovery codes
          </h2>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Add a WebAuthn passkey for phishing-resistant two-factor sign-in.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <label htmlFor="passkey-label" className="sr-only">
            Passkey label
          </label>
          <input
            id="passkey-label"
            type="text"
            maxLength={64}
            value={passkeyLabel}
            onChange={(e) => setPasskeyLabel(e.target.value)}
            placeholder="Passkey label"
            className="min-h-10 min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3 text-sm text-[var(--text-main)]"
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={isEnrolling}
            onClick={() => void handleEnrollPasskey()}
          >
            {isEnrolling ? 'Waiting…' : 'Add passkey'}
          </Button>
        </div>

        {passkeys.length > 0 ? (
          <ul className="mt-4 space-y-2">
            {passkeys.map((pk) => (
              <li
                key={pk.handle}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-[var(--text-main)]">{pk.label}</p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Added {new Date(pk.createdAt).toLocaleDateString()}
                    {pk.backedUp ? ' · Synced' : ' · Single device'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRemovePasskey(pk.handle)}
                  aria-label={`Remove ${pk.label}`}
                  className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-[var(--text-muted)]">No passkeys enrolled yet.</p>
        )}

        {passkeys.length > 0 && mfaVerified ? (
          <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
            <Button
              variant="secondary"
              size="sm"
              disabled={isGeneratingCodes}
              onClick={() => void handleGenerateCodes()}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {isGeneratingCodes ? 'Generating…' : 'Regenerate recovery codes'}
            </Button>

            {recoveryCodes ? (
              <div className="mt-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--canvas)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[var(--warning)]">
                    Shown once — store these codes safely:
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void copyTextToClipboard(recoveryCodes.join('\n')).then((ok) =>
                        showToast(
                          ok ? 'Recovery codes copied.' : 'Could not copy codes.',
                          ok ? 'success' : 'error',
                        ),
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy
                  </button>
                </div>
                <ul className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-xs text-[var(--text-main)]">
                  {recoveryCodes.map((code) => (
                    <li key={code} className="rounded bg-[var(--panel)] px-2 py-1">
                      {code}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Change password */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
        <h2 className="text-base font-semibold text-[var(--text-main)]">Change passphrase</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Requires a recent sign-in. Changing your passphrase signs out all active sessions.
        </p>

        <form method="post" onSubmit={handleChangePassword} className="mt-4 space-y-3" noValidate>
          <div>
            <label
              htmlFor="current-password"
              className="mb-1 block text-xs font-medium text-[var(--text-main)]"
            >
              Current passphrase
            </label>
            <input
              id="current-password"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="min-h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3 text-sm text-[var(--text-main)]"
            />
          </div>
          <div>
            <label
              htmlFor="new-password"
              className="mb-1 block text-xs font-medium text-[var(--text-main)]"
            >
              New passphrase
            </label>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={`At least ${LIMITS.PASSWORD_MIN} characters`}
              className="min-h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3 text-sm text-[var(--text-main)]"
            />
          </div>
          {pwError ? <p className="text-xs text-[var(--danger)]">{pwError}</p> : null}
          <Button type="submit" variant="secondary" size="sm" disabled={isChangingPw}>
            {isChangingPw ? 'Updating…' : 'Update passphrase'}
          </Button>
        </form>
      </section>
    </div>
  );
}
