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
    keyGenerator: rateLimitKey,
    store: new RedisStore({
      prefix: `rl:${options.name}:`,
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<never>,
    }),
    handler: (_req, _res, next) => next(new RateLimitedError()),
  });
}
