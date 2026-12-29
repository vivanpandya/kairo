import type {
  AuthSessionDto,
  GenericMessageDto,
  LoginMfaChallengeDto,
  PasskeyDto,
  PreferencesDto,
  RecoveryCodesDto,
  SessionDto,
  SocketTicketDto,
} from '@kairo/shared';
import { apiRequest } from './httpClient';

export function registerAccount(input: {
  displayName: string;
  email: string;
  password: string;
}): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/register', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function requestVerifiedRegistration(input: {
  displayName: string;
  email: string;
}): Promise<GenericMessageDto> {
  return apiRequest<GenericMessageDto>('/auth/register', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function verifyEmailAccount(input: { token: string; password: string }): Promise<void> {
  return apiRequest<void>('/auth/verify-email', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function resendVerificationEmail(email: string): Promise<GenericMessageDto> {
  return apiRequest<GenericMessageDto>('/auth/resend-verification', {
    method: 'POST',
    body: { email },
    suppressAuthRedirect: true,
  });
}

export function requestPasswordReset(email: string): Promise<GenericMessageDto> {
  return apiRequest<GenericMessageDto>('/auth/forgot-password', {
    method: 'POST',
    body: { email },
    suppressAuthRedirect: true,
  });
}

export function resetPasswordWithToken(input: { token: string; password: string }): Promise<void> {
  return apiRequest<void>('/auth/reset-password', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function loginAccount(input: {
  email: string;
  password: string;
}): Promise<AuthSessionDto | LoginMfaChallengeDto> {
  return apiRequest<AuthSessionDto | LoginMfaChallengeDto>('/auth/login', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function verifyLoginPasskey(input: {
  challengeId: string;
  response: Record<string, unknown>;
}): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/passkey/verify', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function redeemRecoveryCode(input: {
  challengeId: string;
  code: string;
}): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/recovery-code', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function fetchAuthConfig(): Promise<{ authFlow: 'local-demo' | 'verified' }> {
  return apiRequest<{ authFlow: 'local-demo' | 'verified' }>('/auth/config', {
    method: 'GET',
    suppressAuthRedirect: true,
  });
}

export function fetchCurrentSession(): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/me', {
    method: 'GET',
    suppressAuthRedirect: true,
  });
}

export function continueCurrentSession(): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/me/session/continue', {
    method: 'POST',
  });
}

export function logoutAccount(everywhere = false): Promise<void> {
  return apiRequest<void>(everywhere ? '/auth/logout-all' : '/auth/logout', {
    method: 'POST',
    suppressAuthRedirect: true,
  });
}

export function requestSocketTicket(): Promise<SocketTicketDto> {
  return apiRequest<SocketTicketDto>('/auth/socket-ticket', {
    method: 'POST',
  });
}

export function patchPreferences(
  patch: Partial<PreferencesDto>,
): Promise<{ preferences: PreferencesDto }> {
  return apiRequest<{ preferences: PreferencesDto }>('/me/preferences', {
    method: 'PATCH',
    body: patch,
  });
}

export function listActiveSessions(): Promise<{ items: SessionDto[] }> {
  return apiRequest<{ items: SessionDto[] }>('/me/sessions');
}

export function revokeActiveSession(handle: string): Promise<void> {
  return apiRequest<void>(`/me/sessions/${encodeURIComponent(handle)}`, {
    method: 'DELETE',
  });
}

export function changePassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  return apiRequest<void>('/me/change-password', {
    method: 'POST',
    body: input,
  });
}

export function listPasskeys(): Promise<{ items: PasskeyDto[] }> {
  return apiRequest<{ items: PasskeyDto[] }>('/me/passkeys');
}

export function getPasskeyRegistrationOptions(label: string): Promise<{
  challengeId: string;
  expiresAt: string;
  options: Record<string, unknown>;
}> {
  return apiRequest('/me/passkeys/options', {
    method: 'POST',
    body: { label },
  });
}

export function verifyPasskeyRegistration(input: {
  challengeId: string;
  label: string;
  response: Record<string, unknown>;
}): Promise<PasskeyDto> {
  return apiRequest<PasskeyDto>('/me/passkeys/verify', {
    method: 'POST',
    body: input,
  });
}

export function removePasskey(handle: string): Promise<void> {
  return apiRequest<void>(`/me/passkeys/${encodeURIComponent(handle)}`, {
    method: 'DELETE',
  });
}

export function regenerateRecoveryCodes(): Promise<RecoveryCodesDto> {
  return apiRequest<RecoveryCodesDto>('/me/recovery-codes', {
    method: 'POST',
  });
}
