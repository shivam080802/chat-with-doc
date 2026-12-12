import { AsyncLocalStorage } from 'node:async_hooks';

/** Correlation ids only (request id, job id): never user content. */
export type LogContext = Record<string, string | number | undefined>;

const storage = new AsyncLocalStorage<LogContext>();

/**
 * Runs `fn` with fields every log line inside it carries, so a service's log lines can be
 * joined to their request (`reqId`) or job (`queue`, `jobId`) without passing a logger around.
 */
export function withLogContext<T>(context: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...context }, fn);
}

export function currentLogContext(): LogContext {
  return storage.getStore() ?? {};
}
