import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { dataSource } from './database/data-source.js';
import { stopLiveStreams } from './lib/live-streams.js';
import { exitOnFatalErrors, logger } from './lib/logger.js';
import { closeSharedRedis } from './queue/connection.js';
import { closeQueues } from './queue/producers.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;
/** How long live answer streams may run on after SIGTERM before they are stopped. */
const STREAM_GRACE_MS = 15_000;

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
    // Answers can stream for a minute: give them a moment, then end them cleanly (partial
    // answers are saved) so the process exits well before the force timeout.
    const grace = setTimeout(() => {
      const stopped = stopLiveStreams();
      if (stopped) logger.info({ streams: stopped }, 'live answer streams stopped');
      setTimeout(() => server.closeAllConnections(), 3_000).unref();
    }, STREAM_GRACE_MS);
    grace.unref();
    // Stop accepting connections (idle keep-alive ones close now), let in-flight requests
    // finish, then release dependencies.
    server.close(() => {
      void (async () => {
        let code = 0;
        try {
          await dataSource.destroy();
        } catch (err) {
          code = 1;
          logger.error({ err }, 'database close failed');
        }
        await closeQueues().catch((err: unknown) => logger.error({ err }, 'queue close failed'));
        await closeSharedRedis().catch((err: unknown) =>
          logger.error({ err }, 'redis close failed'),
        );
        process.exit(code);
      })();
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

exitOnFatalErrors('api');

main().catch((err: unknown) => {
  logger.fatal({ err }, 'api failed to start');
  process.exit(1);
});
