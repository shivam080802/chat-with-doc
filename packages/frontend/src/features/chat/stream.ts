import { ApiError } from '@/lib/api';
import { notifySessionExpired, refreshSession } from '@/lib/auth/session';
import { tokenStore } from '@/lib/auth/token-store';
import { env } from '@/lib/env';
import type { ChatEvent } from '@/lib/types';

async function errorFrom(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string; details?: unknown };
    };
    if (body.error?.code && body.error.message) {
      return new ApiError(response.status, body.error.code, body.error.message, body.error.details);
    }
  } catch {
    // Not JSON.
  }
  return new ApiError(response.status, 'UNKNOWN_ERROR', 'Something went wrong');
}

function post(conversationId: string, content: string, token: string | null, signal: AbortSignal) {
  return fetch(`${env.apiUrl}/conversations/${conversationId}/messages`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ content }),
  });
}

/**
 * Sends a question and calls `onEvent` for each server-sent event of the answer. Streaming
 * cannot use the axios interceptor, so an expired access token is refreshed here once and
 * the request replayed. Checks that fail before the stream opens throw an `ApiError`.
 */
export async function streamAnswer(
  conversationId: string,
  content: string,
  onEvent: (event: ChatEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let token = tokenStore.get() ?? (await refreshSession().catch(() => null))?.accessToken ?? null;
  let response: Response;
  try {
    response = await post(conversationId, content, token, signal);
    if (response.status === 401) {
      try {
        token = (await refreshSession()).accessToken;
      } catch (err) {
        if (err instanceof ApiError && [401, 403].includes(err.status)) notifySessionExpired();
        throw await errorFrom(response);
      }
      response = await post(conversationId, content, token, signal);
    }
  } catch (err) {
    if (err instanceof ApiError || signal.aborted) throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
  }
  if (!response.ok || !response.body) throw await errorFrom(response);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = raw
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue; // heartbeat comment
      onEvent(JSON.parse(data) as ChatEvent);
    }
  }
}
