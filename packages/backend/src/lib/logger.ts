import { pino } from 'pino';
import { env } from '../config/env.js';

/**
 * Structured JSON logger. Secrets are redacted; request/response bodies are never logged,
 * and callers must never pass document text, prompts, tokens or keys as log fields.
 */
export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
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
