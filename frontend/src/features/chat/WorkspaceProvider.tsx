'use client';

import type {
  ChatMode,
  ConversationChangedEvent,
  ConversationDto,
  TurnDeltaEvent,
  TurnFinishedEvent,
  TurnStartedEvent,
} from '@kairo/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSession } from '@/features/auth/AuthProvider';
import {
  deleteConversation as deleteConversationApi,
  listConversations as listConversationsApi,
  renameConversation as renameConversationApi,
} from '@/services/chatApi';
import { createKairoSocket, type KairoClientSocket } from '@/services/socketClient';

type RealtimeListeners = {
  onTurnStarted: Set<(e: TurnStartedEvent) => void>;
  onTurnDelta: Set<(e: TurnDeltaEvent) => void>;
  onTurnFinished: Set<(e: TurnFinishedEvent) => void>;
  onReconnect: Set<() => void>;
};

interface WorkspaceContextValue {
  conversations: ConversationDto[];
  nextCursor: string | null;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isLoadingList: boolean;
  isLoadingMore: boolean;
  listError: string | null;
  connectionState: 'connecting' | 'connected' | 'disconnected';
  socket: KairoClientSocket | null;
  refreshConversations: (queryOverride?: string) => Promise<void>;
  loadMoreConversations: () => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<ConversationDto>;
  deleteConversation: (id: string) => Promise<void>;
  getDraft: (key: string) => string;
  setDraft: (key: string, value: string) => void;
  clearDraft: (key: string) => void;
  pendingMode: ChatMode;
  setPendingMode: (mode: ChatMode) => void;
  subscribeRealtime: (handlers: {
    onTurnStarted?: (e: TurnStartedEvent) => void;
    onTurnDelta?: (e: TurnDeltaEvent) => void;
    onTurnFinished?: (e: TurnFinishedEvent) => void;
    onReconnect?: () => void;
  }) => () => void;
  isSidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  isMobileDrawerOpen: boolean;
  setMobileDrawerOpen: (open: boolean) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { status, user } = useSession();
  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<
    'connecting' | 'connected' | 'disconnected'
  >('connecting');
  const [socket, setSocket] = useState<KairoClientSocket | null>(null);
  const [pendingMode, setPendingMode] = useState<ChatMode>(
    user?.preferences.defaultMode ?? 'professional',
  );
  const [isSidebarOpen, setSidebarOpen] = useState(true);
  const [isMobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const draftsRef = useRef<Map<string, string>>(new Map());
  const activeAccountRef = useRef<string | null>(null);
  const searchQueryRef = useRef('');
  searchQueryRef.current = searchQuery;

  const listenersRef = useRef<RealtimeListeners>({
    onTurnStarted: new Set(),
    onTurnDelta: new Set(),
    onTurnFinished: new Set(),
    onReconnect: new Set(),
  });

  useEffect(() => {
    if (user?.preferences.defaultMode) {
      setPendingMode(user.preferences.defaultMode);
    }
  }, [user?.preferences.defaultMode]);

  const refreshConversations = useCallback(
    async (queryOverride?: string) => {
      if (status !== 'authenticated') return;
      const q = queryOverride !== undefined ? queryOverride : searchQueryRef.current;
      setIsLoadingList(true);
      setListError(null);
      try {
        const res = await listConversationsApi({ q: q || undefined });
        setConversations(res.items);
        setNextCursor(res.nextCursor);
      } catch {
        setListError('Could not load conversation history.');
      } finally {
        setIsLoadingList(false);
      }
    },
    [status],
  );

  const loadMoreConversations = useCallback(async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await listConversationsApi({
        cursor: nextCursor,
        q: searchQueryRef.current || undefined,
      });
      setConversations((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        const appended = res.items.filter((c) => !seen.has(c.id));
        return [...prev, ...appended];
      });
      setNextCursor(res.nextCursor);
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextCursor, isLoadingMore]);

  // Clear all private state whenever the signed-in account changes or logs out.
  useEffect(() => {
    const nextAccountId = status === 'authenticated' ? (user?.id ?? null) : null;
    if (activeAccountRef.current !== nextAccountId) {
      draftsRef.current.clear();
      setConversations([]);
      setNextCursor(null);
      setSearchQuery('');
      setListError(null);
      activeAccountRef.current = nextAccountId;
    }
  }, [status, user?.id]);

  // Fetch conversations on auth and debounced search.
  useEffect(() => {
    if (status !== 'authenticated') return;
    const timer = window.setTimeout(
      () => {
        void refreshConversations(searchQuery);
      },
      searchQuery ? 220 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [status, searchQuery, refreshConversations]);

  // Manage single Socket.IO connection tied to the authenticated account.
  useEffect(() => {
    if (status !== 'authenticated' || !user?.id) {
      setConnectionState('disconnected');
      setSocket(null);
      return;
    }

    const s = createKairoSocket();
    setSocket(s);
    setConnectionState('connecting');

    let hadConnectedOnce = false;

    const handleConnect = () => {
      setConnectionState('connected');
      if (hadConnectedOnce) {
        void refreshConversations();
        for (const fn of listenersRef.current.onReconnect) {
          fn();
        }
      }
      hadConnectedOnce = true;
    };

    const handleDisconnect = () => {
      setConnectionState('disconnected');
    };

    const handleConnectError = () => {
      setConnectionState('disconnected');
    };

    const handleTurnStarted = (event: TurnStartedEvent) => {
      for (const fn of listenersRef.current.onTurnStarted) {
        fn(event);
      }
    };

    const handleTurnDelta = (event: TurnDeltaEvent) => {
      for (const fn of listenersRef.current.onTurnDelta) {
        fn(event);
      }
    };

    const handleTurnFinished = (event: TurnFinishedEvent) => {
      for (const fn of listenersRef.current.onTurnFinished) {
        fn(event);
      }
    };

    const handleConversationChanged = (event: ConversationChangedEvent) => {
      if (event.changeType === 'deleted') {
        draftsRef.current.delete(event.conversationId);
        setConversations((prev) => prev.filter((c) => c.id !== event.conversationId));
        return;
      }
      if (event.changeType === 'renamed' && event.title) {
        setConversations((prev) =>
          prev.map((c) => (c.id === event.conversationId ? { ...c, title: event.title! } : c)),
        );
        return;
      }
      void refreshConversations();
    };

    s.on('connect', handleConnect);
    s.on('disconnect', handleDisconnect);
    s.on('connect_error', handleConnectError);
    s.on('turn:started', handleTurnStarted);
    s.on('turn:delta', handleTurnDelta);
    s.on('turn:finished', handleTurnFinished);
    s.on('conversation:changed', handleConversationChanged);

    s.connect();

    return () => {
      s.off('connect', handleConnect);
      s.off('disconnect', handleDisconnect);
      s.off('connect_error', handleConnectError);
      s.off('turn:started', handleTurnStarted);
      s.off('turn:delta', handleTurnDelta);
      s.off('turn:finished', handleTurnFinished);
      s.off('conversation:changed', handleConversationChanged);
      s.disconnect();
      setSocket(null);
      setConnectionState('disconnected');
    };
  }, [status, user?.id, refreshConversations]);

  const renameConversation = useCallback(async (id: string, title: string) => {
    const updated = await renameConversationApi(id, title);
    setConversations((prev) => prev.map((c) => (c.id === id ? updated : c)));
    return updated;
  }, []);

  const deleteConversation = useCallback(async (id: string) => {
    await deleteConversationApi(id);
    draftsRef.current.delete(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const getDraft = useCallback((key: string) => draftsRef.current.get(key) ?? '', []);
  const setDraft = useCallback((key: string, value: string) => {
    if (value.length === 0) draftsRef.current.delete(key);
    else draftsRef.current.set(key, value);
  }, []);
  const clearDraft = useCallback((key: string) => {
    draftsRef.current.delete(key);
  }, []);

  const subscribeRealtime = useCallback(
    (handlers: {
      onTurnStarted?: (e: TurnStartedEvent) => void;
      onTurnDelta?: (e: TurnDeltaEvent) => void;
      onTurnFinished?: (e: TurnFinishedEvent) => void;
      onReconnect?: () => void;
    }) => {
      const store = listenersRef.current;
      if (handlers.onTurnStarted) store.onTurnStarted.add(handlers.onTurnStarted);
      if (handlers.onTurnDelta) store.onTurnDelta.add(handlers.onTurnDelta);
      if (handlers.onTurnFinished) store.onTurnFinished.add(handlers.onTurnFinished);
      if (handlers.onReconnect) store.onReconnect.add(handlers.onReconnect);

      return () => {
        if (handlers.onTurnStarted) store.onTurnStarted.delete(handlers.onTurnStarted);
        if (handlers.onTurnDelta) store.onTurnDelta.delete(handlers.onTurnDelta);
        if (handlers.onTurnFinished) store.onTurnFinished.delete(handlers.onTurnFinished);
        if (handlers.onReconnect) store.onReconnect.delete(handlers.onReconnect);
      };
    },
    [],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      conversations,
      nextCursor,
      searchQuery,
      setSearchQuery,
      isLoadingList,
      isLoadingMore,
      listError,
      connectionState,
      socket,
      refreshConversations,
      loadMoreConversations,
      renameConversation,
      deleteConversation,
      getDraft,
      setDraft,
      clearDraft,
      pendingMode,
      setPendingMode,
      subscribeRealtime,
      isSidebarOpen,
      setSidebarOpen,
      isMobileDrawerOpen,
      setMobileDrawerOpen,
    }),
    [
      conversations,
      nextCursor,
      searchQuery,
      isLoadingList,
      isLoadingMore,
      listError,
      connectionState,
      socket,
      refreshConversations,
      loadMoreConversations,
      renameConversation,
      deleteConversation,
      getDraft,
      setDraft,
      clearDraft,
      pendingMode,
      subscribeRealtime,
      isSidebarOpen,
      isMobileDrawerOpen,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used within WorkspaceProvider');
  }
  return ctx;
}
