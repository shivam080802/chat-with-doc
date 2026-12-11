import { Redis, type RedisOptions } from 'ioredis';
import type { ConnectionOptions } from 'bullmq';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/** Creates a Redis client. Unhandled `error` events would crash the process, so always log them. */
export function createRedis(options: RedisOptions = {}): Redis {
  const client = new Redis(env.REDIS_URL, options);
  client.on('error', (err: Error) => logger.warn({ err: err.message }, 'redis connection error'));
  return client;
}

let shared: Redis | undefined;

/** Shared client for the API (rate limits, readiness). Fails fast instead of queueing forever. */
export function getRedis(): Redis {
  shared ??= createRedis({ maxRetriesPerRequest: 1 });
  return shared;
}

export async function closeSharedRedis(): Promise<void> {
  if (!shared) return;
  const client = shared;
  shared = undefined;
  await client.quit().catch(() => client.disconnect());
}

/**
 * Connection options for BullMQ queues and workers. BullMQ requires
 * `maxRetriesPerRequest: null` for workers and manages its own connections, so it gets
 * plain options (not our client instance).
 */
export function bullConnectionOptions(): ConnectionOptions {
  const url = new URL(env.REDIS_URL);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined,
    tls: url.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
