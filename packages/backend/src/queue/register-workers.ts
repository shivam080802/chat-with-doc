import { Worker, type Processor, type Queue } from 'bullmq';
import { withLogContext } from '../lib/log-context.js';
import { env } from '../config/env.js';
import type { EmailSender } from '../providers/email/types.js';
import type { FileStorage } from '../providers/storage/types.js';
import { logger } from '../lib/logger.js';
import type { IngestionService } from '../modules/ingestion/ingest.service.js';
import { bullConnectionOptions } from './connection.js';
import { createEmailProcessor } from './processors/email.processor.js';
import { createFileCleanupProcessor } from './processors/file-cleanup.processor.js';
import { createIngestionProcessor } from './processors/ingestion.processor.js';
import { createSystemProcessor } from './processors/system.processor.js';
import { QUEUE_NAMES } from './queues.js';

export interface WorkerDeps {
  emailSender: EmailSender;
  ingestion: IngestionService;
  storage: () => FileStorage;
  /** Read by the stuck-ingestion sweep to check a version's job state. */
  ingestionQueue: Queue;
}

/** Every log line a job writes carries its queue, job id, name and attempt. */
function traced(processor: Processor): Processor {
  return (job, token) =>
    withLogContext(
      { queue: job.queueName, jobId: job.id, jobName: job.name, attempt: job.attemptsMade + 1 },
      () => processor(job, token),
    );
}

/** One entry per queue. */
export function registerWorkers({
  emailSender,
  ingestion,
  storage,
  ingestionQueue,
}: WorkerDeps): Worker[] {
  const workers = [
    new Worker(QUEUE_NAMES.system, traced(createSystemProcessor({ ingestion, ingestionQueue })), {
      connection: bullConnectionOptions(),
      concurrency: 5,
    }),
    new Worker(QUEUE_NAMES.email, traced(createEmailProcessor(emailSender)), {
      connection: bullConnectionOptions(),
      concurrency: 5,
    }),
    // Parsing runs in its own thread, so the lock keeps renewing during long documents.
    new Worker(QUEUE_NAMES.ingestion, traced(createIngestionProcessor(ingestion)), {
      connection: bullConnectionOptions(),
      concurrency: env.INGESTION_CONCURRENCY,
      lockDuration: 120_000,
    }),
    new Worker(QUEUE_NAMES.fileCleanup, traced(createFileCleanupProcessor(storage)), {
      connection: bullConnectionOptions(),
      concurrency: 2,
    }),
  ];

  for (const worker of workers) {
    worker.on('completed', (job) =>
      logger.debug(
        {
          queue: worker.name,
          jobId: job.id,
          jobName: job.name,
          ms: job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : undefined,
        },
        'job completed',
      ),
    );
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
