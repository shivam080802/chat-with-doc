import type { Request } from 'express';
import { UnauthorizedError } from '../lib/errors.js';
import type { AuthContext } from '../types/express.js';

/**
 * tsoa calls this for every route annotated with `@Security('session')`, before any
 * `@Middlewares` and before validation. Returning resolves the request; throwing rejects it.
 *
 * Phase 0: no session verification exists yet, so protected routes always answer 401.
 * Phase 1 verifies the session cookie here and sets `request.auth`.
 */
export async function expressAuthentication(
  _request: Request,
  securityName: string,
  _scopes?: string[],
): Promise<AuthContext> {
  switch (securityName) {
    case 'session':
      throw new UnauthorizedError();
    default:
      throw new UnauthorizedError();
  }
}

/** For controllers behind `@Security('session')`. The only way to obtain the current user id. */
export function getAuth(request: Request): AuthContext {
  if (!request.auth) throw new UnauthorizedError();
  return request.auth;
}
