import { pino } from 'pino';
import { env } from '../config/env.js';
import { currentLogContext } from './log-context.js';

/**
 * Structured JSON logger. Secrets are redacted; request/response bodies are never logged,
 * and callers must never pass document text, prompts, tokens or keys as log fields.
 */
/**
 * Error fields that can carry user data: TypeORM's `QueryFailedError` copies the SQL and its
 * parameters (emails, password hashes, chat or document text) onto the error, and the
 * driver's `detail` quotes the offending values. Only the code survives.
 */
const UNSAFE_ERROR_FIELDS = ['query', 'parameters', 'driverError', 'detail', 'where'] as const;

export function serializeError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const out = pino.stdSerializers.err(err) as unknown as Record<string, unknown>;
  const driver = (err as { driverError?: { code?: unknown } }).driverError;
  for (const field of UNSAFE_ERROR_FIELDS) delete out[field];
  if (driver && typeof driver.code === 'string') out.sqlState = driver.code;
  return out;
}

/**
 * Request and response fields keep only what is needed to follow a request: no headers (client
 * IPs, the auth forwarder's secret), bodies or sockets. Used by the base logger too, so a raw
 * `req`/`res` passed to any log line is reduced the same way.
 */
export const logSerializers = {
  err: serializeError,
  req: (req: { id?: unknown; method?: string; url?: string }) => ({
    id: req.id,
    method: req.method,
    url: req.url,
  }),
  res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
};

export const logger = pino({
  level: env.LOG_LEVEL,
  serializers: logSerializers,
  // Request or job ids of the current async context (see log-context.ts).
  mixin: () => currentLogContext(),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-auth-proxy-secret"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.accessToken',
      '*.refreshToken',
      '*.link',
      '*.apiKey',
    ],
    censor: '[redacted]',
  },
});

/**
 * A rejected promise nobody awaited or an exception nothing caught leaves the process in an
 * unknown state: log it (structured, with the safe serializer) and exit, so the orchestrator
 * restarts a clean process. Queued jobs are retried and stalled jobs recovered by BullMQ.
 */
export function exitOnFatalErrors(processName: string): void {
  const die = (kind: string) => (err: unknown) => {
    logger.fatal({ err, process: processName }, kind);
    // Give the async log destination a moment to flush.
    setTimeout(() => process.exit(1), 100).unref();
  };
  process.on('unhandledRejection', die('unhandled promise rejection'));
  process.on('uncaughtException', die('uncaught exception'));
}
