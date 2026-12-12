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
  // Shared with the web app's /auth/* forwarder, which sends it with the real client IP
  // (see middleware/rate-limit.ts). Unset: auth limits key on the forwarder's address.
  AUTH_PROXY_SECRET: z.string().min(32).optional(),

  DATABASE_URL: z.string().min(1),
  // Connections per process. One answer uses up to three at once (parallel searches).
  DB_POOL_SIZE: z.coerce.number().int().min(2).max(200).default(20),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  // Backstop for runaway statements in the API and worker (migrations are exempt).
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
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

  // Outgoing email. `smtp` (Gmail + an App Password) or `brevo` (HTTPS API, for hosts that
  // block SMTP ports). The chosen provider's settings are required in production.
  EMAIL_PROVIDER: z.enum(['smtp', 'brevo']).default('smtp'),
  BREVO_API_KEY: z.string().optional(),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  // Document storage: Cloudflare R2 (S3 API). Required in production; checked on first use in dev.
  R2_ACCOUNT_ID: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().default('documents'),
  // Overrides https://{R2_ACCOUNT_ID}.r2.cloudflarestorage.com (any S3-compatible endpoint).
  R2_ENDPOINT: z.string().url().optional(),

  // Upload limits and quotas.
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(50),
  MAX_PAGES: z.coerce.number().int().positive().default(1000),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(200),
  MAX_STORAGE_MB_PER_USER: z.coerce.number().int().positive().default(1024),
  MAX_PROCESSING_PER_USER: z.coerce.number().int().positive().default(5),

  // Ingestion worker.
  INGESTION_CONCURRENCY: z.coerce.number().int().positive().default(2),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().positive().max(100).default(50),
  PARSE_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(120),
  PARSE_MEMORY_MB: z.coerce.number().int().positive().default(1024),

  // Retrieval (query path). Ranking weights live in modules/retrieval/config.ts.
  RETRIEVAL_CANDIDATES: z.coerce.number().int().min(5).max(200).default(40),
  RETRIEVAL_MAX_CHUNKS: z.coerce.number().int().min(1).max(30).default(8),
  RETRIEVAL_CONTEXT_TOKENS: z.coerce.number().int().min(500).max(30000).default(6000),
  RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.5),
  RETRIEVAL_EF_SEARCH: z.coerce.number().int().min(10).max(1000).default(100),
  QUERY_EMBEDDING_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  QUERY_EMBEDDING_CACHE_SECONDS: z.coerce.number().int().min(0).default(86400),

  // Generation. With GROQ_API_KEY set, Groq answers first and the Gemini chat and fallback
  // models take over on timeout/429/413/5xx before the first token; without it Gemini answers.
  // The fast model (Gemini) rewrites follow-ups and summarises long chats.
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_CHAT_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_FALLBACK_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_FAST_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_THINKING_LEVEL: z.enum(['minimal', 'low', 'medium', 'high']).default('low'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

  // Chat. Token budgets bound the cost of every answer.
  CHAT_HISTORY_TOKENS: z.coerce.number().int().min(0).max(8000).default(1500),
  CHAT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(128).max(8192).default(1200),
  CHAT_MAX_PROMPT_TOKENS: z.coerce.number().int().min(2000).max(200_000).default(16_000),
  /** Context budget for whole-document questions ("summarize this document"). */
  CHAT_SUMMARY_CONTEXT_TOKENS: z.coerce.number().int().min(1000).max(100_000).default(10_000),
  CHAT_REWRITE_TIMEOUT_MS: z.coerce.number().int().positive().default(4000),
  CHAT_MESSAGES_PER_DAY: z.coerce.number().int().positive().default(300),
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
  const emailKeys =
    value.EMAIL_PROVIDER === 'brevo'
      ? (['BREVO_API_KEY', 'MAIL_FROM'] as const)
      : (['SMTP_USER', 'SMTP_PASS'] as const);
  for (const key of [
    ...emailKeys,
    'AUTH_PROXY_SECRET',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'GEMINI_API_KEY',
  ] as const) {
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
