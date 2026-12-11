import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env.js';

export const REFRESH_COOKIE = 'rt';
/** The cookie is only ever sent to the auth endpoints. */
const COOKIE_PATH = '/auth';

function options(): CookieOptions {
  return {
    httpOnly: true,
    // Browsers drop Secure cookies on plain http (except localhost in some), so only in production.
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: COOKIE_PATH,
  };
}

export function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(REFRESH_COOKIE, token, { ...options(), expires: expiresAt });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, options());
}
