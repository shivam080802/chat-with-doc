/**
 * The access token lives in this module variable only: never in localStorage, cookies or the
 * DOM, so an XSS payload cannot read it from storage. It is gone on reload and restored by
 * the refresh cookie (see `refreshSession`).
 */
let accessToken: string | null = null;

export const tokenStore = {
  get: (): string | null => accessToken,
  set: (token: string): void => {
    accessToken = token;
  },
  clear: (): void => {
    accessToken = null;
  },
};

/**
 * A non-secret "this browser had a session" flag. The refresh cookie is httpOnly, so JS
 * cannot see it; without this flag every signed-out visitor would trigger a refresh call that
 * is bound to fail. Losing the flag only means signing in again.
 */
const HINT_KEY = 'rag.session';

export function hasSessionHint(): boolean {
  try {
    return window.localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSessionHint(): void {
  try {
    window.localStorage.setItem(HINT_KEY, '1');
  } catch {
    // Storage blocked: the session still works until reload.
  }
}

export function clearSessionHint(): void {
  try {
    window.localStorage.removeItem(HINT_KEY);
  } catch {
    // Nothing to clear.
  }
}
