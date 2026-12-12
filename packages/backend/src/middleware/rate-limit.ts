import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import { env } from '../config/env.js';
import { ipKeyGenerator, rateLimit as expressRateLimit } from 'express-rate-limit';
import type { Redis } from 'ioredis';
import { RedisStore } from 'rate-limit-redis';
import { RateLimitedError } from '../lib/errors.js';
import { getRedis } from '../queue/connection.js';

export interface RateLimitOptions {
  /** Used in the Redis key prefix, e.g. `login`. */
  name: string;
  windowMs: number;
  limit: number;
  redis?: Redis;
  /** Defaults to per user when authenticated, else per IP. Use it to key by something else (e.g. email). */
  key?: (req: Request) => string;
  /** Count only failed requests (status >= 400), e.g. for login attempts. */
  skipSuccessfulRequests?: boolean;
}

const PROXY_SECRET_HEADER = 'x-auth-proxy-secret';
const CLIENT_IP_HEADER = 'x-auth-proxy-client-ip';

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The client's IP for per-IP limits. Auth calls reach the API through the web app's `/auth/*`
 * forwarder, so `req.ip` would be that server for every user. The forwarder sends the real
 * client IP along with `AUTH_PROXY_SECRET`; only then is the header trusted, so a direct
 * caller cannot choose its own IP. Everything else uses `req.ip` (see `TRUST_PROXY`).
 */
export function clientIp(req: Pick<Request, 'ip' | 'get'>): string {
  const secret = env.AUTH_PROXY_SECRET;
  if (secret) {
    const given = req.get(PROXY_SECRET_HEADER);
    const forwarded = req.get(CLIENT_IP_HEADER)?.trim();
    if (given && forwarded && isIP(forwarded) && sameSecret(given, secret)) return forwarded;
  }
  return req.ip ?? 'unknown';
}

/** Authenticated requests are limited per user, everything else per client IP. */
export function rateLimitKey(req: Pick<Request, 'auth' | 'ip' | 'get'>): string {
  if (req.auth?.userId) return `user:${req.auth.userId}`;
  return `ip:${ipKeyGenerator(clientIp(req))}`;
}

/**
 * Redis-backed so limits hold across API replicas. Fails open if Redis is unavailable
 * (availability over strictness); `/ready` reports Redis health separately.
 */
export function rateLimit(options: RateLimitOptions) {
  const redis = options.redis ?? getRedis();
  return expressRateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: true,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    keyGenerator: options.key ?? rateLimitKey,
    store: new RedisStore({
      prefix: `rl:${options.name}:`,
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<never>,
    }),
    handler: (_req, _res, next) => next(new RateLimitedError()),
  });
}

/**
 * Limits by the (unvalidated) `email` in the JSON body, falling back to the IP when it is
 * missing or not a string. Stops one account being hammered from many addresses.
 */
export function emailKey(req: Request): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof email === 'string' && email.length > 0) {
    return `email:${email.trim().toLowerCase().slice(0, 254)}`;
  }
  return rateLimitKey(req);
}

/** Email and client IP together: one address guessing at one account. */
export function emailIpKey(req: Request): string {
  return `${emailKey(req)}|ip:${ipKeyGenerator(clientIp(req))}`;
}
