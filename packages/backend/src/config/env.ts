import { z } from 'zod';

/**
 * The ONLY place process.env is read. Fail fast on bad config at boot.
 * Keep in sync with /.env.example.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  // Serve Swagger UI at /docs and the spec at /openapi.json. Defaults to on outside production.
  API_DOCS_ENABLED: z.stringbool().optional(),
  // Number of reverse-proxy hops in front of the API; needed for correct client IPs (rate limits).
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  // Auth (Phase 1). JWT_SECRET signs access tokens.
  JWT_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  // A just-rotated refresh token is still accepted this long (two tabs, lost responses).
  REFRESH_REUSE_GRACE_SECONDS: z.coerce.number().int().min(0).default(10),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  // Public URL of the web app; used to build links in emails.
  APP_URL: z.string().url().default('http://localhost:3000'),

  // Outgoing email (Gmail SMTP + an App Password). Required in production.
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  // Required from Phase 2 (documents) onward.
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().default('documents'),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(50),

  LLM_PROVIDER: z.enum(['groq', 'gemini']).default('groq'),
  LLM_FALLBACK_PROVIDER: z.enum(['groq', 'gemini']).optional(),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_CHAT_MODEL: z.string().default('gemini-2.5-flash'),
  EMBEDDING_PROVIDER: z.enum(['gemini']).default('gemini'),
  EMBEDDING_MODEL: z.string().default('gemini-embedding-001'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(768),
});

const schemaWithRules = schema.superRefine((value, ctx) => {
  if (value.NODE_ENV !== 'production') return;
  if (value.JWT_SECRET.startsWith('change-me')) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_SECRET'],
      message: 'Replace the placeholder secret',
    });
  }
  for (const key of ['SMTP_USER', 'SMTP_PASS'] as const) {
    if (!value[key]) {
      ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
    }
  }
});

export type Env = z.infer<typeof schema>;

/** Pure parser, exported so tests can exercise it without touching process.env. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  return schemaWithRules.parse(source);
}

export const env = parseEnv(process.env);
