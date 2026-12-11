import { authHttp } from '@/lib/api/http';
import type { AuthSession } from '@/lib/types';
import { clearSessionHint, setSessionHint, tokenStore } from '@/lib/auth/token-store';

/** Stores a fresh session's access token (and the non-secret hint). */
export function applySession(session: AuthSession): void {
  tokenStore.set(session.accessToken);
  setSessionHint();
}

/** Forgets the session in this browser. The server-side revoke is `POST /auth/logout`. */
export function forgetSession(): void {
  tokenStore.clear();
  clearSessionHint();
}

let inflight: Promise<AuthSession> | null = null;

/**
 * Exchanges the refresh cookie for a new access token. Single-flight: concurrent callers
 * (several requests expiring together, React strict-mode double effects) share one request,
 * which matters because the refresh token rotates and can be used only once.
 *
 * Also the right call before opening a streamed request (Phase 4), which cannot use the
 * axios interceptor.
 */
export function refreshSession(): Promise<AuthSession> {
  inflight ??= authHttp
    .post<AuthSession>('/auth/refresh')
    .then(({ data }) => {
      applySession(data);
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

type Listener = () => void;
let onSessionExpired: Listener | null = null;

/** The provider registers what to do when refreshing fails (clear caches, go to /login). */
export function setSessionExpiredHandler(listener: Listener | null): void {
  onSessionExpired = listener;
}

export function notifySessionExpired(): void {
  forgetSession();
  onSessionExpired?.();
}
