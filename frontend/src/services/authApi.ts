import type { AuthSessionDto, PreferencesDto, SocketTicketDto } from '@kairo/shared';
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

export function loginAccount(input: { email: string; password: string }): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/login', {
    method: 'POST',
    body: input,
    suppressAuthRedirect: true,
  });
}

export function fetchCurrentSession(): Promise<AuthSessionDto> {
  return apiRequest<AuthSessionDto>('/auth/me', {
    method: 'GET',
    suppressAuthRedirect: true,
  });
}

export function logoutAccount(): Promise<void> {
  return apiRequest<void>('/auth/logout', {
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
