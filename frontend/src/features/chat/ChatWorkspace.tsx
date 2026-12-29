'use client';

import {
  CHAT_MODES,
  CHAT_MODE_META,
  PROMPT_STARTERS,
  deriveConversationTitle,
  type ChatMode,
  type RatingValue,
  type TurnDto,
} from '@kairo/shared';
import { AlertCircle, PanelLeft, RefreshCw, Sparkles, WifiOff } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/features/auth/AuthProvider';
import {
  createConversation,
  getConversation,
  getTurn,
  listTurns,
  rateTurn,
  sendTurnRest,
  stopTurnRest,
} from '@/services/chatApi';
import { ApiClientError } from '@/services/httpClient';
import { createUuid, getFirstName } from '@/utils/format';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { INITIAL_CHAT_STATE, chatReducer, type ClientTurn } from './chatReducer';
import { useWorkspace } from './WorkspaceProvider';

interface ChatWorkspaceProps {
  conversationId?: string;
}

const LIVE_NOTICE_KEY = 'kairo-live-privacy-dismissed';

export function ChatWorkspace({ conversationId }: ChatWorkspaceProps) {
  const router = useRouter();
  const { user, aiMode, aiModel } = useSession();
  const { showToast } = useToast();
  const {
    connectionState,
    socket,
    refreshConversations,
    getDraft,
    setDraft,
    clearDraft,
    pendingMode,
    setPendingMode,
    subscribeRealtime,
    isSidebarOpen,
    setSidebarOpen,
    setMobileDrawerOpen,
  } = useWorkspace();

  const [state, dispatch] = useReducer(chatReducer, {
    ...INITIAL_CHAT_STATE,
    accountId: user?.id ?? null,
    conversationId: conversationId ?? null,
    isLoadingHistory: Boolean(conversationId),
  });

  const draftKey = conversationId ?? '__new__';
  const [composerText, setComposerText] = useState(() => getDraft(draftKey));
  const [conversationMode, setConversationMode] = useState<ChatMode>(pendingMode);
  const [conversationTitle, setConversationTitle] = useState<string>('New chat');
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [liveNoticeDismissed, setLiveNoticeDismissed] = useState(true);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCreateIdRef = useRef<string | null>(null);
  const pollingTimerRef = useRef<number | null>(null);
  const sendLockRef = useRef(false);
  const activeConvIdRef = useRef<string | undefined>(conversationId);
  activeConvIdRef.current = conversationId;

  const assistantName = user?.preferences.assistantName || 'Kairo';
  const firstName = getFirstName(user?.displayName ?? '');

  const isGenerating =
    state.activeTurnId !== null || state.turns.some((t) => t.status === 'generating');

  useEffect(() => {
    setComposerText(getDraft(draftKey));
  }, [draftKey, getDraft]);

  useEffect(() => {
    if (!conversationId) {
      setConversationMode(pendingMode);
      setConversationTitle('New chat');
    }
  }, [conversationId, pendingMode]);

  useEffect(() => {
    if (aiMode !== 'gemini') {
      setLiveNoticeDismissed(true);
      return;
    }
    try {
      setLiveNoticeDismissed(localStorage.getItem(LIVE_NOTICE_KEY) === '1');
    } catch {
      setLiveNoticeDismissed(false);
    }
  }, [aiMode]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSeconds]);

  const stopPolling = useCallback(() => {
    if (pollingTimerRef.current !== null) {
      window.clearInterval(pollingTimerRef.current);
      pollingTimerRef.current = null;
    }
  }, []);

  const loadHistory = useCallback(async (convId: string) => {
    dispatch({ type: 'LOAD_HISTORY_START' });
    try {
      const [conv, turnsPage] = await Promise.all([getConversation(convId), listTurns(convId)]);
      if (activeConvIdRef.current !== convId) return;
      setConversationMode(conv.mode);
      setConversationTitle(conv.title);
      dispatch({
        type: 'LOAD_HISTORY_SUCCESS',
        conversationId: convId,
        items: turnsPage.items,
        nextCursor: turnsPage.nextCursor,
        activeTurnId: turnsPage.activeTurnId,
      });
    } catch (err) {
      if (activeConvIdRef.current !== convId) return;
      const msg =
        err instanceof ApiClientError && err.status === 404
          ? 'This conversation could not be found or was deleted.'
          : 'Could not load this conversation. Please try again.';
      dispatch({ type: 'LOAD_HISTORY_ERROR', message: msg });
    }
  }, []);

  // Reset and load history when navigating between conversations or accounts.
  useEffect(() => {
    stopPolling();
    dispatch({
      type: 'RESET_FOR_CONVERSATION',
      accountId: user?.id ?? null,
      conversationId: conversationId ?? null,
    });
    if (conversationId) {
      void loadHistory(conversationId);
    }
    return () => stopPolling();
  }, [conversationId, user?.id, loadHistory, stopPolling]);

  // Subscribe to realtime Socket.IO events scoped to this conversation.
  useEffect(() => {
    return subscribeRealtime({
      onTurnStarted: (event) => {
        if (event.conversationId !== activeConvIdRef.current) return;
        dispatch({ type: 'TURN_STARTED', event });
        setLiveAnnouncement(`${assistantName} is thinking…`);
      },
      onTurnDelta: (event) => {
        if (event.conversationId !== activeConvIdRef.current) return;
        dispatch({ type: 'TURN_DELTA', event });
      },
      onTurnFinished: (event) => {
        if (event.conversationId !== activeConvIdRef.current) return;
        stopPolling();
        dispatch({ type: 'TURN_FINISHED', event });
        if (event.status === 'completed') {
          setLiveAnnouncement(`${assistantName} finished replying.`);
        } else if (event.status === 'cancelled') {
          setLiveAnnouncement('Reply stopped.');
        } else if (event.status === 'blocked') {
          setLiveAnnouncement('Reply was blocked by safety filters.');
        } else {
          setLiveAnnouncement('Reply could not be completed.');
        }
        if (event.turn.retryAfterSeconds && event.turn.retryAfterSeconds > 0) {
          setCooldownSeconds(event.turn.retryAfterSeconds);
        }
      },
      onReconnect: () => {
        const curr = activeConvIdRef.current;
        if (curr) {
          void loadHistory(curr);
        }
      },
    });
  }, [subscribeRealtime, assistantName, loadHistory, stopPolling]);

  // Reconcile any active generating turn via REST polling when socket is disconnected or past a gap.
  const startPollingTurn = useCallback(
    (convId: string, turnId: string) => {
      stopPolling();
      let attempts = 0;
      pollingTimerRef.current = window.setInterval(() => {
        attempts += 1;
        if (attempts > 60 || activeConvIdRef.current !== convId) {
          stopPolling();
          return;
        }
        void getTurn(convId, turnId)
          .then((turn) => {
            if (activeConvIdRef.current !== convId) return;
            dispatch({ type: 'TURN_UPSERT', turn });
            if (turn.status !== 'generating') {
              stopPolling();
            }
          })
          .catch(() => {
            // Keep polling briefly until deadline.
          });
      }, 1500);
    },
    [stopPolling],
  );

  const generatingTurnId =
    state.turns.find(
      (t) => t.status === 'generating' && !t.isOptimistic && !t.id.startsWith('optimistic:'),
    )?.id ?? null;

  // Reconcile any active generating turn via REST polling so route transitions or missed events never strand the UI.
  useEffect(() => {
    if (!conversationId || !generatingTurnId) {
      stopPolling();
      return;
    }
    startPollingTurn(conversationId, generatingTurnId);
  }, [conversationId, generatingTurnId, startPollingTurn, stopPolling]);

  function handleDraftChange(next: string) {
    setComposerText(next);
    setDraft(draftKey, next);
  }

  function dismissLiveNotice() {
    setLiveNoticeDismissed(true);
    try {
      localStorage.setItem(LIVE_NOTICE_KEY, '1');
    } catch {
      // ignore
    }
  }

  async function submitMessage(options: {
    text: string;
    retryOf?: string;
    clearInputOnAccept: boolean;
  }) {
    if (sendLockRef.current || isGenerating || cooldownSeconds > 0) return;
    const text = options.text;
    if (text.trim().length === 0) return;

    sendLockRef.current = true;
    const requestId = createUuid();
    let targetConvId = activeConvIdRef.current;
    let isBrandNewConv = false;

    try {
      if (!targetConvId) {
        const clientCreateId = pendingCreateIdRef.current ?? createUuid();
        pendingCreateIdRef.current = clientCreateId;
        const created = await createConversation({
          clientCreateId,
          mode: pendingMode,
          title: deriveConversationTitle(text),
        });
        pendingCreateIdRef.current = null;
        targetConvId = created.id;
        isBrandNewConv = true;
        setDraft(targetConvId, '');
      }

      dispatch({
        type: 'OPTIMISTIC_SEND',
        conversationId: targetConvId,
        requestId,
        userText: text,
        model: aiModel,
        retryOf: options.retryOf,
      });

      const acceptedTurn = await sendCommandOneTransport(targetConvId, {
        requestId,
        text,
        retryOf: options.retryOf,
      });

      if (options.clearInputOnAccept) {
        setComposerText('');
        clearDraft(draftKey);
      }

      if (isBrandNewConv) {
        void refreshConversations();
        router.replace(`/chat/${targetConvId}`);
      } else {
        dispatch({ type: 'TURN_UPSERT', turn: acceptedTurn });
        if (acceptedTurn.status === 'generating' && connectionState !== 'connected') {
          startPollingTurn(targetConvId, acceptedTurn.id);
        }
      }
      setLiveAnnouncement('Message sent. Waiting for reply…');
    } catch (error) {
      dispatch({ type: 'OPTIMISTIC_ROLLBACK', requestId });
      if (error instanceof ApiClientError) {
        if (error.error.retryAfterSeconds && error.error.retryAfterSeconds > 0) {
          setCooldownSeconds(error.error.retryAfterSeconds);
        }
        showToast(error.message, 'error');
      } else {
        showToast('Message could not be sent. Your draft is saved.', 'error');
      }
    } finally {
      dispatch({ type: 'SUBMIT_DONE' });
      sendLockRef.current = false;
    }
  }

  async function sendCommandOneTransport(
    targetConvId: string,
    payload: { requestId: string; text: string; retryOf?: string },
  ): Promise<TurnDto> {
    if (socket && socket.connected) {
      try {
        return await new Promise<TurnDto>((resolve, reject) => {
          const ackPromise = socket.timeout(8000).emitWithAck('chat:send', {
            conversationId: targetConvId,
            requestId: payload.requestId,
            text: payload.text,
            retryOf: payload.retryOf,
          });
          ackPromise
            .then((res) => {
              if (res.ok) resolve(res.data);
              else
                reject(
                  new ApiClientError(res.error.code === 'RATE_LIMITED' ? 429 : 400, res.error),
                );
            })
            .catch(reject);
        });
      } catch (err) {
        // Explicit server rejection should NOT replay over REST.
        if (err instanceof ApiClientError) {
          throw err;
        }
        // Lost acknowledgement: replay the exact same requestId once over REST.
        return sendTurnRest(targetConvId, payload);
      }
    }
    return sendTurnRest(targetConvId, payload);
  }

  async function handleStop() {
    if (!conversationId) return;
    const activeTurn = state.turns.find((t) => t.status === 'generating' && !t.isOptimistic);
    if (!activeTurn) return;

    try {
      let stopped: TurnDto;
      if (socket && socket.connected) {
        try {
          const res = await socket.timeout(6000).emitWithAck('chat:stop', {
            conversationId,
            turnId: activeTurn.id,
          });
          if (!res.ok) {
            throw new ApiClientError(400, res.error);
          }
          stopped = res.data;
        } catch (err) {
          if (err instanceof ApiClientError) throw err;
          stopped = await stopTurnRest(conversationId, activeTurn.id);
        }
      } else {
        stopped = await stopTurnRest(conversationId, activeTurn.id);
      }
      dispatch({ type: 'TURN_UPSERT', turn: stopped });
      stopPolling();
      setLiveAnnouncement('Reply stopped.');
    } catch {
      showToast('Could not stop the reply right now.', 'error');
    }
  }

  async function handleLoadOlder() {
    if (!conversationId || !state.nextBeforeCursor || state.isLoadingOlder) return;
    dispatch({ type: 'LOAD_OLDER_START' });
    try {
      const page = await listTurns(conversationId, { before: state.nextBeforeCursor });
      dispatch({
        type: 'LOAD_OLDER_SUCCESS',
        items: page.items,
        nextCursor: page.nextCursor,
      });
    } catch {
      dispatch({ type: 'LOAD_OLDER_END' });
      showToast('Could not load earlier messages.', 'error');
    }
  }

  async function handleRate(turn: ClientTurn, next: RatingValue | null) {
    if (!conversationId) return;
    const previous = turn.rating;
    dispatch({ type: 'TURN_RATING_SET', turnId: turn.id, rating: next });
    try {
      const updated = await rateTurn(conversationId, turn.id, next);
      dispatch({ type: 'TURN_RATING_SET', turnId: turn.id, rating: updated.rating });
    } catch {
      // Roll back cleanly on failure.
      dispatch({ type: 'TURN_RATING_SET', turnId: turn.id, rating: previous });
      showToast('Could not save feedback. Reverted.', 'error');
    }
  }

  function handleRetry(turn: ClientTurn) {
    void submitMessage({
      text: turn.userText,
      retryOf: turn.id.startsWith('optimistic:') ? undefined : turn.id,
      clearInputOnAccept: false,
    });
  }

  function handleStarterSelect(prompt: string) {
    handleDraftChange(prompt);
    textareaRef.current?.focus();
  }

  const isEmptyState = !conversationId;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--canvas)]">
      {/* Quiet top bar */}
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth < 768) setMobileDrawerOpen(true);
              else setSidebarOpen(!isSidebarOpen);
            }}
            aria-label="Toggle sidebar"
            className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
          >
            <PanelLeft className="h-5 w-5" aria-hidden="true" />
          </button>

          <h1 className="truncate text-sm font-medium text-[var(--text-main)] sm:text-[15px]">
            {isEmptyState ? assistantName : conversationTitle}
          </h1>

          {aiMode === 'demo' ? (
            <span className="hidden shrink-0 items-center gap-1 rounded-full border border-[var(--halo-highlight)]/35 bg-[var(--success-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--halo-highlight)] sm:inline-flex">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Demo mode · simulated replies
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {connectionState === 'disconnected' ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-bg)] px-2.5 py-1 text-xs text-[var(--warning)]"
              role="status"
            >
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Using HTTP fallback</span>
            </span>
          ) : null}

          {isEmptyState ? (
            <label className="sr-only" htmlFor="chat-mode-select">
              Chat mode
            </label>
          ) : null}
          {isEmptyState ? (
            <select
              id="chat-mode-select"
              value={pendingMode}
              onChange={(e) => setPendingMode(e.target.value as ChatMode)}
              className="min-h-9 cursor-pointer rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 text-xs font-medium text-[var(--text-main)] hover:border-[var(--border-strong)]"
            >
              {CHAT_MODES.map((m) => (
                <option key={m} value={m}>
                  {CHAT_MODE_META[m].label}
                </option>
              ))}
            </select>
          ) : (
            <span className="rounded-lg bg-[var(--surface-hover)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)]">
              {CHAT_MODE_META[conversationMode].label}
            </span>
          )}
        </div>
      </header>

      {/* Subtle polite screen-reader announcement region */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Live Gemini privacy notice before first use */}
      {aiMode === 'gemini' && !liveNoticeDismissed ? (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--panel)] px-4 py-2.5 text-xs text-[var(--text-secondary)] sm:px-6">
          <div className="mx-auto flex max-w-[780px] flex-wrap items-center justify-between gap-2">
            <p>
              Selected conversation text is sent to Google Gemini. Free-tier requests may be
              reviewed to improve the service — avoid sharing secrets or confidential data.
            </p>
            <button
              type="button"
              onClick={dismissLiveNotice}
              className="cursor-pointer font-medium text-[var(--accent)] hover:underline"
            >
              Got it
            </button>
          </div>
        </div>
      ) : null}

      {/* Main body: centered new-chat state OR active scrolling transcript */}
      {isEmptyState ? (
        <div className="kairo-scroll flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6">
          <div className="flex w-full max-w-[780px] flex-col items-center">
            <KairoHalo size={64} state="idle" />
            <h2 className="mt-5 text-center text-[clamp(1.75rem,3.4vw,2.6rem)] font-semibold tracking-tight text-[var(--text-main)]">
              What are we working on, {firstName}?
            </h2>
            {aiMode === 'demo' ? (
              <p className="mt-2 text-center text-xs font-medium text-[var(--halo-highlight)] sm:hidden">
                Demo mode · simulated replies
              </p>
            ) : null}

            <div className="mt-7 w-full">
              <Composer
                value={composerText}
                onChange={handleDraftChange}
                onSend={() => void submitMessage({ text: composerText, clearInputOnAccept: true })}
                onStop={() => void handleStop()}
                isGenerating={isGenerating}
                isSubmitting={state.isSubmitting}
                cooldownSeconds={cooldownSeconds}
                assistantName={assistantName}
                textareaRef={textareaRef}
              />
            </div>

            <div className="mt-5 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {PROMPT_STARTERS.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  onClick={() => handleStarterSelect(starter.prompt)}
                  className="flex min-h-16 cursor-pointer flex-col items-start justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--panel)]/70 px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]"
                >
                  <span className="text-sm font-medium text-[var(--text-main)]">
                    {starter.label}
                  </span>
                  <span className="mt-0.5 text-xs text-[var(--text-muted)]">{starter.hint}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : state.isLoadingHistory ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex flex-col items-center gap-3">
            <KairoHalo size={40} state="waiting" />
            <p className="text-sm text-[var(--text-secondary)]">Loading conversation…</p>
          </div>
        </div>
      ) : state.historyError ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-6 text-center">
            <AlertCircle className="mx-auto h-6 w-6 text-[var(--danger)]" aria-hidden="true" />
            <p className="mt-3 text-sm text-[var(--text-main)]">{state.historyError}</p>
            <div className="mt-4 flex justify-center gap-2">
              <button
                type="button"
                onClick={() => void loadHistory(conversationId)}
                className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--surface-raised)] px-4 text-sm font-medium text-[var(--text-main)] hover:bg-[var(--surface-hover)]"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                onClick={() => router.replace('/chat')}
                className="inline-flex min-h-10 cursor-pointer items-center rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-ink)]"
              >
                New chat
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <MessageList
            turns={state.turns}
            assistantName={assistantName}
            hasOlder={state.hasOlder}
            isLoadingOlder={state.isLoadingOlder}
            onLoadOlder={handleLoadOlder}
            onRetry={handleRetry}
            onRate={(turn, next) => void handleRate(turn, next)}
          />
          <div className="shrink-0 border-t border-[var(--border-subtle)]/70 bg-[var(--canvas)] px-4 pt-3 pb-[max(0.9rem,env(safe-area-inset-bottom))] sm:px-6">
            <div className="mx-auto w-full max-w-[780px]">
              <Composer
                value={composerText}
                onChange={handleDraftChange}
                onSend={() => void submitMessage({ text: composerText, clearInputOnAccept: true })}
                onStop={() => void handleStop()}
                isGenerating={isGenerating}
                isSubmitting={state.isSubmitting}
                cooldownSeconds={cooldownSeconds}
                assistantName={assistantName}
                textareaRef={textareaRef}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
