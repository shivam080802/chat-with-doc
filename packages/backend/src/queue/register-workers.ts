import { Worker } from 'bullmq';
import { env } from '../config/env.js';
import type { EmailSender } from '../providers/email/types.js';
import type { FileStorage } from '../providers/storage/types.js';
import { logger } from '../lib/logger.js';
import type { IngestionService } from '../modules/ingestion/ingest.service.js';
import { bullConnectionOptions } from './connection.js';
import { createEmailProcessor } from './processors/email.processor.js';
import { createFileCleanupProcessor } from './processors/file-cleanup.processor.js';
import { createIngestionProcessor } from './processors/ingestion.processor.js';
import { systemProcessor } from './processors/system.processor.js';
import { QUEUE_NAMES } from './queues.js';

export interface WorkerDeps {
  emailSender: EmailSender;
  ingestion: IngestionService;
  storage: () => FileStorage;
}

/** One entry per queue. */
export function registerWorkers({ emailSender, ingestion, storage }: WorkerDeps): Worker[] {
  const workers = [
    new Worker(QUEUE_NAMES.system, systemProcessor, {
      connection: bullConnectionOptions(),
      concurrency: 5,
    }),
    new Worker(QUEUE_NAMES.email, createEmailProcessor(emailSender), {
      connection: bullConnectionOptions(),
      concurrency: 5,
    }),
    // Parsing runs in its own thread, so the lock keeps renewing during long documents.
    new Worker(QUEUE_NAMES.ingestion, createIngestionProcessor(ingestion), {
      connection: bullConnectionOptions(),
      concurrency: env.INGESTION_CONCURRENCY,
      lockDuration: 120_000,
    }),
    new Worker(QUEUE_NAMES.fileCleanup, createFileCleanupProcessor(storage), {
      connection: bullConnectionOptions(),
      concurrency: 2,
    }),
  ];

  for (const worker of workers) {
    worker.on('failed', (job, err) =>
      logger.warn(
        { queue: worker.name, jobId: job?.id, jobName: job?.name, err: err.message },
        'job failed',
      ),
    );
    worker.on('error', (err) =>
      logger.error({ queue: worker.name, err: err.message }, 'worker error'),
    );
  }
  return workers;
}
