'use client';

import type { RatingValue } from '@kairo/shared';
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Copy,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { useToast } from '@/components/ui/Toast';
import { copyTextToClipboard } from '@/utils/format';
import type { ClientTurn } from './chatReducer';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageListProps {
  turns: ClientTurn[];
  assistantName: string;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  onLoadOlder: () => Promise<void>;
  onRetry: (turn: ClientTurn) => void;
  onRate: (turn: ClientTurn, next: RatingValue | null) => void;
}

export function MessageList({
  turns,
  assistantName,
  hasOlder,
  isLoadingOlder,
  onLoadOlder,
  onRetry,
  onRate,
}: MessageListProps) {
  const { showToast } = useToast();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [showJumpButton, setShowJumpButton] = useState(false);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const isNearBottomRef = useRef(true);
  const prevScrollHeightRef = useRef<number | null>(null);
  const prevTurnCountRef = useRef(turns.length);

  const handleScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 120;
    isNearBottomRef.current = nearBottom;
    setShowJumpButton(!nearBottom);
  }, []);

  // Preserve reading anchor when older turns are prepended.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (prevScrollHeightRef.current !== null) {
      const diff = el.scrollHeight - prevScrollHeightRef.current;
      if (diff > 0) {
        el.scrollTop += diff;
      }
      prevScrollHeightRef.current = null;
      prevTurnCountRef.current = turns.length;
      return;
    }

    if (turns.length > prevTurnCountRef.current && isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevTurnCountRef.current = turns.length;
  }, [turns.length]);

  // Initial scroll to bottom when opening an existing conversation.
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  async function handleLoadOlder() {
    const el = scrollerRef.current;
    if (el) {
      prevScrollHeightRef.current = el.scrollHeight;
    }
    await onLoadOlder();
  }

  function jumpToLatest() {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    isNearBottomRef.current = true;
    setShowJumpButton(false);
  }

  async function handleCopy(turn: ClientTurn) {
    const ok = await copyTextToClipboard(turn.assistantText);
    if (ok) {
      setCopiedTurnId(turn.id);
      window.setTimeout(() => setCopiedTurnId((curr) => (curr === turn.id ? null : curr)), 1800);
    } else {
      showToast('Could not copy message.', 'error');
    }
  }

  return (
    <div className="relative flex-1 overflow-hidden">
      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        className="kairo-scroll h-full overflow-y-auto px-4 pt-6 pb-8 sm:px-6"
        aria-label="Conversation transcript"
      >
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-7">
          {hasOlder ? (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void handleLoadOlder()}
                disabled={isLoadingOlder}
                className="min-h-10 cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--panel)] px-4 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)] disabled:opacity-50"
              >
                {isLoadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
              </button>
            </div>
          ) : null}

          {turns.map((turn) => {
            const isGenerating = turn.status === 'generating';
            const isWaitingFirstText = isGenerating && turn.assistantText.length === 0;
            const isStreaming = isGenerating && turn.assistantText.length > 0;
            const canRetry =
              turn.status === 'failed' ||
              turn.status === 'interrupted' ||
              turn.status === 'cancelled';
            const canRate = turn.status === 'completed' && !turn.isOptimistic;

            return (
              <article key={turn.requestId} className="kairo-message-enter flex flex-col gap-4">
                {/* User prompt bubble */}
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md border border-[var(--border-subtle)] bg-[var(--surface-user-bubble)] px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--text-main)] [overflow-wrap:anywhere] sm:max-w-[76%] sm:text-base">
                    {turn.userText}
                  </div>
                </div>

                {/* Assistant reading column */}
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 shrink-0">
                    <KairoHalo
                      size={26}
                      state={isWaitingFirstText ? 'waiting' : isStreaming ? 'streaming' : 'static'}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-2">
                      <span className="text-sm font-medium text-[var(--text-main)]">
                        {assistantName}
                      </span>
                      {turn.retryOf ? (
                        <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                          Retry
                        </span>
                      ) : null}
                      {turn.status === 'cancelled' ? (
                        <span className="rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                          Stopped
                        </span>
                      ) : null}
                      {turn.needsSnapshot && isGenerating ? (
                        <span className="rounded-md bg-[var(--warning-bg)] px-1.5 py-0.5 text-[11px] text-[var(--warning)]">
                          Still generating…
                        </span>
                      ) : null}
                    </div>

                    {isWaitingFirstText ? (
                      <p className="text-sm text-[var(--text-secondary)]">Thinking…</p>
                    ) : null}

                    {turn.assistantText.length > 0 ? (
                      <MarkdownMessage content={turn.assistantText} isStreaming={isStreaming} />
                    ) : null}

                    {turn.safeErrorMessage && turn.status !== 'completed' ? (
                      <div
                        role="alert"
                        className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--text-main)]"
                      >
                        <AlertTriangle
                          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--danger)]"
                          aria-hidden="true"
                        />
                        <span>{turn.safeErrorMessage}</span>
                      </div>
                    ) : null}

                    {/* Action row for finished turns */}
                    {!isGenerating ? (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1">
                        {turn.assistantText.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => void handleCopy(turn)}
                            aria-label="Copy reply"
                            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
                          >
                            {copiedTurnId === turn.id ? (
                              <>
                                <Check
                                  className="h-3.5 w-3.5 text-[var(--success)]"
                                  aria-hidden="true"
                                />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                Copy
                              </>
                            )}
                          </button>
                        ) : null}

                        {canRate ? (
                          <>
                            <button
                              type="button"
                              onClick={() => onRate(turn, turn.rating === 'up' ? null : 'up')}
                              aria-label="Helpful reply"
                              aria-pressed={turn.rating === 'up'}
                              className={`inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--surface-hover)] ${
                                turn.rating === 'up'
                                  ? 'text-[var(--accent)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                              }`}
                            >
                              <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRate(turn, turn.rating === 'down' ? null : 'down')}
                              aria-label="Unhelpful reply"
                              aria-pressed={turn.rating === 'down'}
                              className={`inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--surface-hover)] ${
                                turn.rating === 'down'
                                  ? 'text-[var(--danger)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                              }`}
                            >
                              <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </>
                        ) : null}

                        {canRetry ? (
                          <button
                            type="button"
                            onClick={() => onRetry(turn)}
                            aria-label="Retry this message"
                            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Retry
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {showJumpButton ? (
        <div className="pointer-events-none absolute right-0 bottom-3 left-0 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--panel)] px-3.5 text-xs font-medium text-[var(--text-main)] shadow-lg hover:bg-[var(--surface-hover)]"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            Jump to latest
          </button>
        </div>
      ) : null}
    </div>
  );
}
