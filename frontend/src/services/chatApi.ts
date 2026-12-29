import type {
  AdminAnalyticsDto,
  AnalyticsDays,
  ChatMode,
  ConversationDto,
  ConversationListDto,
  RatingValue,
  TurnDto,
  TurnListDto,
} from '@kairo/shared';
import { apiRequest } from './httpClient';

export function createConversation(input: {
  clientCreateId: string;
  mode: ChatMode;
  title?: string;
}): Promise<ConversationDto> {
  return apiRequest<ConversationDto>('/conversations', {
    method: 'POST',
    body: input,
  });
}

export function listConversations(
  params: {
    cursor?: string;
    limit?: number;
    q?: string;
  } = {},
): Promise<ConversationListDto> {
  const qs = new URLSearchParams();
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.q && params.q.trim()) qs.set('q', params.q.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest<ConversationListDto>(`/conversations${suffix}`);
}

export function getConversation(conversationId: string): Promise<ConversationDto> {
  return apiRequest<ConversationDto>(`/conversations/${encodeURIComponent(conversationId)}`);
}

export function renameConversation(
  conversationId: string,
  title: string,
): Promise<ConversationDto> {
  return apiRequest<ConversationDto>(`/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: { title },
  });
}

export function deleteConversation(conversationId: string): Promise<void> {
  return apiRequest<void>(`/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
  });
}

export function listTurns(
  conversationId: string,
  params: { before?: string; limit?: number } = {},
): Promise<TurnListDto> {
  const qs = new URLSearchParams();
  if (params.before) qs.set('before', params.before);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiRequest<TurnListDto>(
    `/conversations/${encodeURIComponent(conversationId)}/turns${suffix}`,
  );
}

export function sendTurnRest(
  conversationId: string,
  input: { requestId: string; text: string; retryOf?: string },
): Promise<TurnDto> {
  return apiRequest<TurnDto>(`/conversations/${encodeURIComponent(conversationId)}/turns`, {
    method: 'POST',
    body: input,
  });
}

export function getTurn(conversationId: string, turnId: string): Promise<TurnDto> {
  return apiRequest<TurnDto>(
    `/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}`,
  );
}

export function stopTurnRest(conversationId: string, turnId: string): Promise<TurnDto> {
  return apiRequest<TurnDto>(
    `/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/stop`,
    { method: 'POST' },
  );
}

export function rateTurn(
  conversationId: string,
  turnId: string,
  rating: RatingValue | null,
): Promise<TurnDto> {
  return apiRequest<TurnDto>(
    `/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/rating`,
    { method: 'PUT', body: { rating } },
  );
}

export function fetchAdminAnalytics(days: AnalyticsDays): Promise<AdminAnalyticsDto> {
  return apiRequest<AdminAnalyticsDto>(`/admin/analytics?days=${days}`);
}
