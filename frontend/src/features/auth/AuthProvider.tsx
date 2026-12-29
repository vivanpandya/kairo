'use client';

import type { AiRuntimeMode, AuthSessionDto, PreferencesDto, PublicUserDto } from '@kairo/shared';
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
import { useRouter } from 'next/navigation';
import {
  fetchCurrentSession,
  loginAccount,
  logoutAccount,
  patchPreferences,
  registerAccount,
} from '@/services/authApi';
import { setUnauthorizedHandler } from '@/services/httpClient';

const AUTH_CHANNEL_NAME = 'kairo-auth-events';

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'unauthenticated';
  user: PublicUserDto | null;
  aiMode: AiRuntimeMode;
  aiModel: string;
  sessionExpiresAt: string | null;
  refreshSession: () => Promise<AuthSessionDto | null>;
  register: (input: {
    displayName: string;
    email: string;
    password: string;
  }) => Promise<AuthSessionDto>;
  login: (input: { email: string; password: string }) => Promise<AuthSessionDto>;
  logout: () => Promise<void>;
  updatePreferences: (patch: Partial<PreferencesDto>) => Promise<PreferencesDto>;
  applyThemeLocally: (prefs: Pick<PreferencesDto, 'theme' | 'reduceMotion'>) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyDocumentPreferences(prefs: Pick<PreferencesDto, 'theme' | 'reduceMotion'>): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', prefs.theme);
  document.documentElement.setAttribute(
    'data-reduce-motion',
    prefs.reduceMotion ? 'true' : 'false',
  );
  try {
    localStorage.setItem('kairo-theme', prefs.theme);
    localStorage.setItem('kairo-reduce-motion', prefs.reduceMotion ? 'true' : 'false');
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [status, setStatus] = useState<'loading' | 'authenticated' | 'unauthenticated'>('loading');
  const [user, setUser] = useState<PublicUserDto | null>(null);
  const [aiMode, setAiMode] = useState<AiRuntimeMode>('demo');
  const [aiModel, setAiModel] = useState<string>('kairo-demo-local');
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const redirectInFlightRef = useRef(false);

  const clearClientSession = useCallback(() => {
    setUser(null);
    setSessionExpiresAt(null);
    setStatus('unauthenticated');
  }, []);

  const applySession = useCallback((session: AuthSessionDto) => {
    redirectInFlightRef.current = false;
    setUser(session.user);
    setAiMode(session.aiMode);
    setAiModel(session.aiModel);
    setSessionExpiresAt(session.sessionExpiresAt);
    setStatus('authenticated');
    applyDocumentPreferences(session.user.preferences);
  }, []);

  const refreshSession = useCallback(async (): Promise<AuthSessionDto | null> => {
    try {
      const session = await fetchCurrentSession();
      applySession(session);
      return session;
    } catch {
      clearClientSession();
      return null;
    }
  }, [applySession, clearClientSession]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (redirectInFlightRef.current) return;
      redirectInFlightRef.current = true;
      clearClientSession();
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        router.replace('/login');
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [clearClientSession, router]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'logout') {
        clearClientSession();
        router.replace('/login');
      } else if (event.data?.type === 'login') {
        void refreshSession();
      }
    };
    return () => {
      channel.close();
    };
  }, [clearClientSession, refreshSession, router]);

  const register = useCallback(
    async (input: { displayName: string; email: string; password: string }) => {
      const session = await registerAccount(input);
      applySession(session);
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        channel.postMessage({ type: 'login' });
        channel.close();
      }
      return session;
    },
    [applySession],
  );

  const login = useCallback(
    async (input: { email: string; password: string }) => {
      const session = await loginAccount(input);
      applySession(session);
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        channel.postMessage({ type: 'login' });
        channel.close();
      }
      return session;
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    try {
      await logoutAccount();
    } finally {
      clearClientSession();
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        channel.postMessage({ type: 'logout' });
        channel.close();
      }
      router.replace('/login');
    }
  }, [clearClientSession, router]);

  const updatePreferences = useCallback(
    async (patch: Partial<PreferencesDto>): Promise<PreferencesDto> => {
      const result = await patchPreferences(patch);
      setUser((prev) => (prev ? { ...prev, preferences: result.preferences } : prev));
      applyDocumentPreferences(result.preferences);
      return result.preferences;
    },
    [],
  );

  const applyThemeLocally = useCallback((prefs: Pick<PreferencesDto, 'theme' | 'reduceMotion'>) => {
    applyDocumentPreferences(prefs);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      aiMode,
      aiModel,
      sessionExpiresAt,
      refreshSession,
      register,
      login,
      logout,
      updatePreferences,
      applyThemeLocally,
    }),
    [
      status,
      user,
      aiMode,
      aiModel,
      sessionExpiresAt,
      refreshSession,
      register,
      login,
      logout,
      updatePreferences,
      applyThemeLocally,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useSession(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useSession must be used within AuthProvider');
  }
  return ctx;
}
