import { defineConfig } from 'vitest/config';

// No tests yet: they are added after the project is complete (RAG evaluation first).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://rag:rag@localhost:5432/rag',
      REDIS_URL: 'redis://localhost:6379',
      LOG_LEVEL: 'silent',
    },
  },
});
