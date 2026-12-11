import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT, errors } from 'jose';
import { env } from '../../config/env.js';
import { AppError, UnauthorizedError } from '../../lib/errors.js';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const ISSUER = 'rag-api';
const AUDIENCE = 'rag-web';

/** Lets the client tell "refresh and retry" apart from "log in again". */
export class TokenExpiredError extends AppError {
  constructor() {
    super('TOKEN_EXPIRED', 401, 'Access token expired');
  }
}

export interface AccessToken {
  token: string;
  expiresIn: number;
}

/** Short-lived, stateless. The only claim that matters is `sub` = userId. */
export async function signAccessToken(userId: string): Promise<AccessToken> {
  const expiresIn = env.ACCESS_TOKEN_TTL_SECONDS;
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${expiresIn}s`)
    .sign(secret);
  return { token, expiresIn };
}

/** Returns the userId, or throws `UnauthorizedError` (code `TOKEN_EXPIRED` when only expired). */
export async function verifyAccessToken(token: string): Promise<string> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw new UnauthorizedError();
    return payload.sub;
  } catch (err) {
    if (err instanceof errors.JWTExpired) throw new TokenExpiredError();
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError('Invalid access token');
  }
}

/** 256 bits of randomness, URL-safe. Used for refresh and password-reset tokens. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens are high-entropy, so a fast hash is enough; only the hash is stored. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
