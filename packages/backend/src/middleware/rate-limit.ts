import type { Request } from 'express';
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

/** Authenticated requests are limited per user, everything else per client IP. */
export function rateLimitKey(req: Pick<Request, 'auth' | 'ip'>): string {
  if (req.auth?.userId) return `user:${req.auth.userId}`;
  return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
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
  return `${emailKey(req)}|${rateLimitKey({ ip: req.ip })}`;
}
