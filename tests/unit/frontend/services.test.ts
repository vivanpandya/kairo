import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiRequest, setUnauthorizedHandler } from '@/services/httpClient';
import {
  fetchCurrentSession,
  loginAccount,
  logoutAccount,
  patchPreferences,
  registerAccount,
  requestSocketTicket,
} from '@/services/authApi';
import {
  createConversation,
  deleteConversation,
  fetchAdminAnalytics,
  getConversation,
  getTurn,
  listConversations,
  listTurns,
  rateTurn,
  renameConversation,
  sendTurnRest,
  stopTurnRest,
} from '@/services/chatApi';
import { getSocketOrigin } from '@/services/socketClient';

describe('frontend API services', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setUnauthorizedHandler(null);
  });

  it('sends X-Kairo-Client header, parses data envelope, and handles 204', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE' || String(_url).endsWith('/logout')) {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await registerAccount({ displayName: 'A', email: 'a@b.com', password: 'password12345' });
    await loginAccount({ email: 'a@b.com', password: 'password12345' });
    await fetchCurrentSession();
    await logoutAccount();
    await requestSocketTicket();
    await patchPreferences({ theme: 'light' });
    await createConversation({ clientCreateId: 'id-1', mode: 'casual' });
    await listConversations({ cursor: 'c1', limit: 10, q: 'hello' });
    await getConversation('conv-1');
    await renameConversation('conv-1', 'New title');
    await deleteConversation('conv-1');
    await listTurns('conv-1', { before: 'b1', limit: 10 });
    await sendTurnRest('conv-1', { requestId: 'r1', text: 'hi' });
    await getTurn('conv-1', 't1');
    await stopTurnRest('conv-1', 't1');
    await rateTurn('conv-1', 't1', 'up');
    await fetchAdminAnalytics(7);

    expect(fetchSpy).toHaveBeenCalled();
    const postInit = fetchSpy.mock.calls[0]?.[1];
    expect((postInit?.headers as Record<string, string>)['x-kairo-client']).toBe('web');
    expect(getSocketOrigin()).toBeTruthy();
  });

  it('throws ApiClientError with Retry-After and invokes unauthorized handler on 401', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 'RATE_LIMITED', message: 'Wait', traceId: 'tr-1' },
        }),
        { status: 429, headers: { 'retry-after': '17' } },
      ),
    );
    await expect(apiRequest('/conversations')).rejects.toMatchObject({
      status: 429,
      error: { code: 'RATE_LIMITED', retryAfterSeconds: 17 },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 401, headers: { 'x-request-id': 'tr-2' } }),
    );
    await expect(apiRequest('/conversations')).rejects.toBeInstanceOf(ApiClientError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
