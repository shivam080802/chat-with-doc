import { Worker } from 'bullmq';
import type { EmailSender } from '../providers/email/types.js';
import { logger } from '../lib/logger.js';
import { bullConnectionOptions } from './connection.js';
import { createEmailProcessor } from './processors/email.processor.js';
import { systemProcessor } from './processors/system.processor.js';
import { QUEUE_NAMES } from './queues.js';

/** One entry per queue. Later phases add `ingestion` and `file-cleanup` processors here. */
export function registerWorkers(emailSender: EmailSender): Worker[] {
  const workers = [
    new Worker(QUEUE_NAMES.system, systemProcessor, {
      connection: bullConnectionOptions(),
      concurrency: 5,
    }),
    new Worker(QUEUE_NAMES.email, createEmailProcessor(emailSender), {
      connection: bullConnectionOptions(),
      concurrency: 5,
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
