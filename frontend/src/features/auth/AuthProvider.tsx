'use client';

import type {
  AiRuntimeMode,
  AuthSessionDto,
  LoginMfaChallengeDto,
  PreferencesDto,
  PublicUserDto,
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
import { useRouter } from 'next/navigation';
import {
  continueCurrentSession,
  fetchAuthConfig,
  fetchCurrentSession,
  loginAccount,
  logoutAccount,
  patchPreferences,
  registerAccount,
} from '@/services/authApi';
import { useToast } from '@/components/ui/Toast';
import { setUnauthorizedHandler } from '@/services/httpClient';

const AUTH_CHANNEL_NAME = 'kairo-auth-events';

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'unauthenticated';
  user: PublicUserDto | null;
  aiMode: AiRuntimeMode;
  aiModel: string;
  authFlow: 'local-demo' | 'verified';
  sessionExpiresAt: string | null;
  idleExpiresAt: string | null;
  mfaVerified: boolean;
  restrictedRecovery: boolean;
  refreshSession: () => Promise<AuthSessionDto | null>;
  continueSession: () => Promise<void>;
  register: (input: {
    displayName: string;
    email: string;
    password: string;
  }) => Promise<AuthSessionDto>;
  login: (input: {
    email: string;
    password: string;
  }) => Promise<AuthSessionDto | LoginMfaChallengeDto>;
  completeSession: (session: AuthSessionDto) => void;
  logout: (everywhere?: boolean) => Promise<void>;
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

export function isMfaChallenge(
  result: AuthSessionDto | LoginMfaChallengeDto,
): result is LoginMfaChallengeDto {
  return 'mfaRequired' in result && result.mfaRequired === true;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { showToast } = useToast();
  const [status, setStatus] = useState<'loading' | 'authenticated' | 'unauthenticated'>('loading');
  const [user, setUser] = useState<PublicUserDto | null>(null);
  const [aiMode, setAiMode] = useState<AiRuntimeMode>('demo');
  const [aiModel, setAiModel] = useState<string>('kairo-demo-local');
  const [authFlow, setAuthFlow] = useState<'local-demo' | 'verified'>('local-demo');
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const [idleExpiresAt, setIdleExpiresAt] = useState<string | null>(null);
  const [mfaVerified, setMfaVerified] = useState(false);
  const [restrictedRecovery, setRestrictedRecovery] = useState(false);
  const redirectInFlightRef = useRef(false);
  const sessionEpoch = useRef(0);

  const clearClientSession = useCallback(() => {
    sessionEpoch.current += 1;
    setUser(null);
    setSessionExpiresAt(null);
    setIdleExpiresAt(null);
    setMfaVerified(false);
    setRestrictedRecovery(false);
    setStatus('unauthenticated');
  }, []);

  const applySession = useCallback((session: AuthSessionDto) => {
    sessionEpoch.current += 1;
    redirectInFlightRef.current = false;
    setUser(session.user);
    setAiMode(session.aiMode);
    setAiModel(session.aiModel);
    setAuthFlow(session.authFlow);
    setSessionExpiresAt(session.sessionExpiresAt);
    setIdleExpiresAt(session.idleExpiresAt);
    setMfaVerified(session.mfaVerified);
    setRestrictedRecovery(session.restrictedRecovery);
    setStatus('authenticated');
    applyDocumentPreferences(session.user.preferences);
  }, []);

  const refreshSession = useCallback(async (): Promise<AuthSessionDto | null> => {
    const epoch = ++sessionEpoch.current;
    try {
      const session = await fetchCurrentSession();
      if (epoch !== sessionEpoch.current) return null;
      applySession(session);
      return session;
    } catch {
      if (epoch === sessionEpoch.current) {
        clearClientSession();
        void fetchAuthConfig()
          .then((cfg) => {
            if (epoch === sessionEpoch.current) setAuthFlow(cfg.authFlow);
          })
          .catch(() => {
            // Keep default local-demo fallback if backend is unreachable.
          });
      }
      return null;
    }
  }, [applySession, clearClientSession]);

  const continueSession = useCallback(async () => {
    const session = await continueCurrentSession();
    applySession(session);
  }, [applySession]);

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
        sessionEpoch.current += 1;
        setStatus('loading');
        setUser(null);
        void refreshSession();
      }
    };
    return () => {
      channel.close();
    };
  }, [clearClientSession, refreshSession, router]);

  const broadcastLogin = useCallback(() => {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.postMessage({ type: 'login' });
      channel.close();
    }
  }, []);

  const completeSession = useCallback(
    (session: AuthSessionDto) => {
      applySession(session);
      broadcastLogin();
    },
    [applySession, broadcastLogin],
  );

  const register = useCallback(
    async (input: { displayName: string; email: string; password: string }) => {
      const session = await registerAccount(input);
      applySession(session);
      broadcastLogin();
      return session;
    },
    [applySession, broadcastLogin],
  );

  const login = useCallback(
    async (input: { email: string; password: string }) => {
      const result = await loginAccount(input);
      if (!isMfaChallenge(result)) {
        applySession(result);
        broadcastLogin();
      }
      return result;
    },
    [applySession, broadcastLogin],
  );

  const logout = useCallback(
    async (everywhere = false) => {
      try {
        await logoutAccount(everywhere);
      } catch {
        showToast('Sign out could not be confirmed. Check your connection and try again.', 'error');
        return;
      }
      clearClientSession();
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        channel.postMessage({ type: 'logout' });
        channel.close();
      }
      router.replace('/login');
    },
    [clearClientSession, router, showToast],
  );

  const updatePreferences = useCallback(
    async (patch: Partial<PreferencesDto>): Promise<PreferencesDto> => {
      const epoch = sessionEpoch.current;
      const result = await patchPreferences(patch);
      if (epoch !== sessionEpoch.current) return result.preferences;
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
      authFlow,
      sessionExpiresAt,
      idleExpiresAt,
      mfaVerified,
      restrictedRecovery,
      refreshSession,
      continueSession,
      register,
      login,
      completeSession,
      logout,
      updatePreferences,
      applyThemeLocally,
    }),
    [
      status,
      user,
      aiMode,
      aiModel,
      authFlow,
      sessionExpiresAt,
      idleExpiresAt,
      mfaVerified,
      restrictedRecovery,
      refreshSession,
      continueSession,
      register,
      login,
      completeSession,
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
