'use client';

import {
  CHAT_MODES,
  CHAT_MODE_META,
  THEMES,
  assistantNameSchema,
  type ChatMode,
  type PreferencesDto,
  type ThemePreference,
} from '@kairo/shared';
import { ArrowLeft, Check, Loader2, LogOut, Monitor, Moon, PanelLeft, Sun } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/features/auth/AuthProvider';
import { useWorkspace } from '@/features/chat/WorkspaceProvider';
import { SecurityPanel } from '@/features/settings/SecurityPanel';
import { ApiClientError } from '@/services/httpClient';

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: typeof Moon }[] = [
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'system', label: 'System', icon: Monitor },
];

export default function SettingsPage() {
  const { user, updatePreferences, applyThemeLocally, logout } = useSession();
  const { isSidebarOpen, setSidebarOpen, setMobileDrawerOpen } = useWorkspace();
  const { showToast } = useToast();

  const savedPrefs: PreferencesDto = user?.preferences ?? {
    theme: 'dark',
    assistantName: 'Kairo',
    defaultMode: 'professional',
    reduceMotion: false,
  };

  const [confirmAll, setConfirmAll] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  async function signOutEverywhere() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout(true);
    } finally {
      setSigningOut(false);
      setConfirmAll(false);
    }
  }

  const [theme, setTheme] = useState<ThemePreference>(savedPrefs.theme);
  const [assistantName, setAssistantName] = useState(savedPrefs.assistantName);
  const [defaultMode, setDefaultMode] = useState<ChatMode>(savedPrefs.defaultMode);
  const [reduceMotion, setReduceMotion] = useState(savedPrefs.reduceMotion);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  useEffect(() => {
    setTheme(savedPrefs.theme);
    setAssistantName(savedPrefs.assistantName);
    setDefaultMode(savedPrefs.defaultMode);
    setReduceMotion(savedPrefs.reduceMotion);
  }, [savedPrefs.theme, savedPrefs.assistantName, savedPrefs.defaultMode, savedPrefs.reduceMotion]);

  // Apply live preview locally while editing.
  useEffect(() => {
    applyThemeLocally({ theme, reduceMotion });
  }, [theme, reduceMotion, applyThemeLocally]);

  async function handleSave() {
    setNameError(null);
    const parsedName = assistantNameSchema.safeParse(assistantName);
    if (!parsedName.success) {
      setNameError(parsedName.error.issues[0]?.message ?? 'Enter a valid assistant name.');
      return;
    }

    const previous = savedPrefs;
    setSaveState('saving');
    try {
      await updatePreferences({
        theme,
        assistantName: parsedName.data,
        defaultMode,
        reduceMotion,
      });
      setSaveState('saved');
      showToast('Preferences saved.', 'success');
      window.setTimeout(() => setSaveState((curr) => (curr === 'saved' ? 'idle' : curr)), 2200);
    } catch (error) {
      // Roll back local preview on failure.
      setTheme(previous.theme);
      setAssistantName(previous.assistantName);
      setDefaultMode(previous.defaultMode);
      setReduceMotion(previous.reduceMotion);
      applyThemeLocally({ theme: previous.theme, reduceMotion: previous.reduceMotion });
      setSaveState('error');
      const message =
        error instanceof ApiClientError ? error.message : 'Could not save preferences.';
      showToast(message, 'error');
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--canvas)]">
      <header className="flex min-h-14 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 sm:px-5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth < 768) setMobileDrawerOpen(true);
              else setSidebarOpen(!isSidebarOpen);
            }}
            aria-label="Toggle sidebar"
            className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
          >
            <PanelLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <h1 className="text-[15px] font-medium text-[var(--text-main)]">Settings</h1>
        </div>

        <Link
          href="/chat"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to chat
        </Link>
      </header>

      <div className="kairo-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto grid w-full max-w-4xl gap-8 lg:grid-cols-[1.2fr_0.8fr]">
          {/* Controls */}
          <div className="space-y-6">
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
              <h2 className="text-base font-semibold text-[var(--text-main)]">Appearance</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Choose a calm surface for day or night reading.
              </p>

              <fieldset className="mt-4">
                <legend className="sr-only">Theme mode</legend>
                <div className="grid grid-cols-3 gap-2.5">
                  {THEME_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = theme === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setTheme(opt.value)}
                        aria-pressed={active}
                        className={`flex min-h-12 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-xs font-medium transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-main)]'
                            : 'border-[var(--border-subtle)] bg-[var(--canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-main)]'
                        }`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <label className="mt-4 flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-4 py-3">
                <div>
                  <span className="block text-sm font-medium text-[var(--text-main)]">
                    Reduce motion
                  </span>
                  <span className="block text-xs text-[var(--text-secondary)]">
                    Keep the halo static and disable entrance transitions.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={reduceMotion}
                  onChange={(e) => setReduceMotion(e.target.checked)}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>
            </section>

            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
              <h2 className="text-base font-semibold text-[var(--text-main)]">Assistant</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Customize the display name and default tone for new conversations.
              </p>

              <div className="mt-4 space-y-4">
                <div>
                  <label
                    htmlFor="assistant-name"
                    className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
                  >
                    Assistant display name
                  </label>
                  <input
                    id="assistant-name"
                    type="text"
                    maxLength={32}
                    value={assistantName}
                    onChange={(e) => setAssistantName(e.target.value)}
                    aria-invalid={Boolean(nameError)}
                    className="min-h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] px-3.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)]"
                  />
                  {nameError ? (
                    <p className="mt-1.5 text-xs text-[var(--danger)]">{nameError}</p>
                  ) : (
                    <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                      Display only — never alters server-owned model instructions.
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="default-mode"
                    className="mb-1.5 block text-sm font-medium text-[var(--text-main)]"
                  >
                    Default mode for new chats
                  </label>
                  <select
                    id="default-mode"
                    value={defaultMode}
                    onChange={(e) => setDefaultMode(e.target.value as ChatMode)}
                    className="min-h-11 w-full cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] pr-9 pl-3.5 text-sm text-[var(--text-main)] focus:border-[var(--accent)]"
                  >
                    {CHAT_MODES.map((m) => (
                      <option key={m} value={m}>
                        {CHAT_MODE_META[m].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-3">
                <div className="text-xs text-[var(--text-secondary)]" aria-live="polite">
                  {saveState === 'saving'
                    ? 'Saving…'
                    : saveState === 'saved'
                      ? 'Saved'
                      : saveState === 'error'
                        ? 'Save failed — reverted.'
                        : ''}
                </div>
                <Button
                  variant="primary"
                  onClick={() => void handleSave()}
                  disabled={saveState === 'saving'}
                >
                  {saveState === 'saving' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : saveState === 'saved' ? (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      Saved
                    </>
                  ) : (
                    'Save preferences'
                  )}
                </Button>
              </div>
            </section>

            <SecurityPanel />

            <section className="flex items-center justify-between gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[var(--text-main)]">Account</p>
                <p className="truncate text-xs text-[var(--text-secondary)]">{user?.email}</p>
              </div>
              <Button variant="secondary" onClick={() => void logout()}>
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Sign out
              </Button>
            </section>
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
              <div>
                <h2 className="text-sm font-medium">Session security</h2>
                <p className="text-sm text-[var(--text-secondary)]">
                  End all active sessions, including this one.
                </p>
              </div>
              <Button variant="secondary" onClick={() => setConfirmAll(true)}>
                Sign out everywhere
              </Button>
            </section>
            <ConfirmDialog
              open={confirmAll}
              title="Sign out on every device?"
              description="You will need to sign in again. Unsaved drafts on your devices may be lost."
              confirmLabel="Sign out everywhere"
              isPending={signingOut}
              onConfirm={() => void signOutEverywhere()}
              onCancel={() => !signingOut && setConfirmAll(false)}
            />
          </div>

          {/* Live Preview */}
          <aside className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5 lg:sticky lg:top-6 lg:self-start">
            <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Live preview
            </p>
            <div className="mt-4 space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] p-4">
              <div className="flex justify-end">
                <div className="rounded-2xl rounded-br-md border border-[var(--border-subtle)] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-sm text-[var(--text-main)]">
                  Explain a stack in one line.
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <KairoHalo size={26} state={reduceMotion ? 'static' : 'idle'} />
                <div>
                  <p className="text-xs font-semibold text-[var(--text-main)]">
                    {assistantName.trim() || 'Kairo'}
                  </p>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    Last in, first out — like taking the top book off a neat pile.
                  </p>
                  <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                    Mode: {CHAT_MODE_META[defaultMode].label} · Theme:{' '}
                    {THEMES.includes(theme) ? theme : 'dark'}
                  </p>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
