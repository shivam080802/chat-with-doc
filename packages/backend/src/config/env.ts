import { z } from 'zod';

/**
 * The ONLY place process.env is read. Fail fast on bad config at boot.
 * Keep in sync with /.env.example.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  // Optional while the skeleton has no feature code; required as modules land.
  DATABASE_URL: z.string().optional(),
  JWT_SECRET: z.string().min(32).optional(),
  REDIS_URL: z.string().optional(),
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

export const env = schema.parse(process.env);
export type Env = z.infer<typeof schema>;
