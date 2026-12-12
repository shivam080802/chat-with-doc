import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { ForbiddenError } from '../lib/errors.js';

/** `CORS_ORIGIN` may list several origins, comma-separated. Shared with the CORS middleware. */
export const allowedOrigins = env.CORS_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowed = new Set(allowedOrigins);

/**
 * CSRF defense for cookie-authenticated routes (refresh, logout) on top of `SameSite=Strict`:
 * a browser always sends `Origin` on cross-origin POSTs, so a foreign origin is refused.
 * Requests without `Origin` (curl, server-to-server) are not browser CSRF and pass.
 */
export const requireSameOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get('origin');
  if (origin !== undefined && !allowed.has(origin)) {
    next(new ForbiddenError('Origin not allowed'));
    return;
  }
  next();
};
