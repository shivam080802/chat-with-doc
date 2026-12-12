import { dataSource } from './database/data-source.js';
import { exitOnFatalErrors, logger } from './lib/logger.js';
import { createIngestionService } from './modules/ingestion/ingest.service.js';
import { createEmailSender } from './providers/email/index.js';
import { getEmbeddingProvider, getFileStorage } from './providers/factory.js';
import { createQueue, JOB_NAMES, QUEUE_NAMES } from './queue/queues.js';
import { registerWorkers } from './queue/register-workers.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  await dataSource.initialize();
  const ingestionQueue = createQueue(QUEUE_NAMES.ingestion);
  const workers = registerWorkers({
    emailSender: createEmailSender(),
    ingestion: createIngestionService({
      dataSource,
      storage: getFileStorage,
      embedder: getEmbeddingProvider,
    }),
    storage: getFileStorage,
    ingestionQueue,
  });

  // Idempotent: the scheduler id makes repeated boots update one schedule instead of adding more.
  const systemQueue = createQueue(QUEUE_NAMES.system);
  await systemQueue.upsertJobScheduler(
    JOB_NAMES.authCleanup,
    { pattern: '0 3 * * *' },
    { name: JOB_NAMES.authCleanup },
  );
  await systemQueue.upsertJobScheduler(
    JOB_NAMES.ingestionSweep,
    { every: 10 * 60_000 },
    { name: JOB_NAMES.ingestionSweep, opts: { attempts: 1 } },
  );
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
    // close() waits for in-flight jobs to finish. A job cut off by the force timeout is
    // picked up again as stalled by another worker.
    let code = 0;
    try {
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all([systemQueue.close(), ingestionQueue.close()]);
      await dataSource.destroy();
    } catch (err) {
      code = 1;
      logger.error({ err }, 'worker shutdown failed');
    }
    process.exit(code);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

exitOnFatalErrors('worker');

main().catch((err: unknown) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
