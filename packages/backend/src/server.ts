import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { dataSource } from './database/data-source.js';
import { logger } from './lib/logger.js';
import { closeSharedRedis } from './queue/connection.js';
import { closeQueues } from './queue/producers.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  await dataSource.initialize();
  const app = createApp();
  const server: Server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, 'api listening');
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'api shutting down');
    const force = setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    // Stop accepting connections, let in-flight requests finish, then release dependencies.
    server.close(() => {
      void (async () => {
        await dataSource.destroy();
        await closeQueues();
        await closeSharedRedis();
        process.exit(0);
      })();
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'api failed to start');
  process.exit(1);
});
