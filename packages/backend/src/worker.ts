import { dataSource } from './database/data-source.js';
import { logger } from './lib/logger.js';
import { registerWorkers } from './queue/register-workers.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  await dataSource.initialize();
  const workers = registerWorkers();
  logger.info({ queues: workers.map((w) => w.name) }, 'worker started');

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    const force = setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    // close() waits for in-flight jobs to finish.
    await Promise.all(workers.map((w) => w.close()));
    await dataSource.destroy();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
