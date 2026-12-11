import type { Request } from 'express';
import { UnauthorizedError } from '../lib/errors.js';
import { verifyAccessToken } from '../modules/auth/tokens.js';
import type { AuthContext } from '../types/express.js';

/**
 * tsoa calls this for every route annotated with `@Security('bearer')`, before any
 * `@Middlewares` and before validation. Returning resolves the request; throwing rejects it.
 *
 * Verifies the `Authorization: Bearer <access token>` JWT statelessly and sets
 * `request.auth`. The user id comes from the verified token only, never from the request.
 */
export async function expressAuthentication(
  request: Request,
  securityName: string,
  _scopes?: string[],
): Promise<AuthContext> {
  if (securityName !== 'bearer') throw new UnauthorizedError();

  const [scheme, token, ...rest] = (request.get('authorization') ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
    throw new UnauthorizedError();
  }
  const auth: AuthContext = { userId: await verifyAccessToken(token) };
  request.auth = auth;
  return auth;
}

/** For controllers behind `@Security('bearer')`. The only way to obtain the current user id. */
export function getAuth(request: Request): AuthContext {
  if (!request.auth) throw new UnauthorizedError();
  return request.auth;
}
