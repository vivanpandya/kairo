'use client';

import { LIMITS, countCodePoints, detectPotentialSecret } from '@kairo/shared';
import { ArrowUp, ShieldAlert, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  isGenerating: boolean;
  isSubmitting: boolean;
  cooldownSeconds: number;
  placeholder?: string;
  assistantName: string;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  isGenerating,
  isSubmitting,
  cooldownSeconds,
  placeholder,
  assistantName,
  textareaRef: externalRef,
}: ComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalRef ?? internalRef;
  const [isComposing, setIsComposing] = useState(false);
  const [secretWarningAcknowledgedFor, setSecretWarningAcknowledgedFor] = useState<string | null>(
    null,
  );

  const codePoints = countCodePoints(value);
  const isOverLimit = codePoints > LIMITS.PROMPT_MAX_CODE_POINTS;
  const showCounter = codePoints >= LIMITS.PROMPT_COUNTER_THRESHOLD;
  const isEmpty = value.trim().length === 0;
  const secretMatch = useMemo(() => detectPotentialSecret(value), [value]);
  const showSecretWarning =
    secretMatch !== null && secretWarningAcknowledgedFor !== `${secretMatch.kind}:${value.length}`;
  const canSend =
    !isEmpty && !isOverLimit && !isGenerating && !isSubmitting && cooldownSeconds <= 0;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // Grow from 1 to ~6 lines (168px) before internal scrolling.
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 168);
    el.style.height = `${nextHeight}px`;
  }, [value, textareaRef]);

  function attemptSend() {
    if (!canSend) return;
    if (showSecretWarning) {
      textareaRef.current?.focus();
      return;
    }
    setSecretWarningAcknowledgedFor(null);
    onSend();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || isComposing || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    attemptSend();
  }

  return (
    <div className="w-full space-y-2">
      {showSecretWarning && secretMatch ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-bg)] px-3.5 py-2 text-xs text-[var(--text-main)]"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <span>
              {secretMatch.warning} Remove sensitive credentials before sending (checked locally on
              your device).
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => textareaRef.current?.focus()}
              className="cursor-pointer font-medium text-[var(--text-main)] underline"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => {
                setSecretWarningAcknowledgedFor(`${secretMatch.kind}:${value.length}`);
              }}
              className="cursor-pointer font-medium text-[var(--warning)] hover:underline"
            >
              Send anyway
            </button>
          </div>
        </div>
      ) : null}

      <div className="relative flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-raised)]/95 shadow-[0_10px_34px_rgba(0,0,0,0.22)] backdrop-blur-md transition-[border-color,box-shadow] duration-150 focus-within:border-[var(--border-strong)]">
        <label htmlFor="kairo-composer" className="sr-only">
          Message {assistantName}
        </label>
        <textarea
          ref={textareaRef}
          id="kairo-composer"
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          placeholder={placeholder ?? `Ask ${assistantName} anything…`}
          enterKeyHint="send"
          className="kairo-scroll w-full resize-none bg-transparent px-4 pt-3.5 pb-12 text-[15px] leading-relaxed text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none sm:text-base"
          style={{ maxHeight: 168 }}
          aria-describedby={showCounter || cooldownSeconds > 0 ? 'kairo-composer-meta' : undefined}
        />

        <div className="absolute right-2.5 bottom-2.5 left-3.5 flex items-center justify-between gap-3">
          <div id="kairo-composer-meta" className="min-h-5 text-xs text-[var(--text-muted)]">
            {cooldownSeconds > 0 ? (
              <span className="font-medium text-[var(--warning)]" role="status">
                Rate limit active — try again in {cooldownSeconds}s
              </span>
            ) : showCounter ? (
              <span className={isOverLimit ? 'font-medium text-[var(--danger)]' : ''}>
                {codePoints.toLocaleString()} / {LIMITS.PROMPT_MAX_CODE_POINTS.toLocaleString()}
              </span>
            ) : (
              <span className="hidden sm:inline">Enter to send · Shift+Enter for newline</span>
            )}
          </div>

          {isGenerating ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop generating"
              className="inline-flex h-10 min-w-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[var(--danger-bg)] px-3 text-sm font-medium text-[var(--danger)] transition-transform hover:bg-[var(--danger)]/20 active:scale-95"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={attemptSend}
              disabled={!canSend}
              aria-label="Send message"
              className="inline-flex h-10 min-w-10 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] px-3 text-[var(--accent-ink)] transition-[background-color,transform,opacity] hover:bg-[var(--accent-hover)] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
            >
              <ArrowUp className="h-4.5 w-4.5 stroke-[2.25]" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
