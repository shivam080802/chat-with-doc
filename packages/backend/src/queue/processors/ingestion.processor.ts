import { UnrecoverableError, type Processor } from 'bullmq';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { IngestionService } from '../../modules/ingestion/ingest.service.js';
import { ParseError } from '../../modules/ingestion/parsed-document.js';
import { JOB_NAMES, type IngestVersionPayload } from '../queues.js';

const GENERIC = 'We could not process this file. Please try uploading it again.';

/**
 * Runs ingestion jobs. Problems with the file itself (`ParseError`) fail the version at once
 * with the parser's user-safe reason; anything else (network, provider, database) is retried
 * by BullMQ, and the version is marked failed only after the last attempt.
 */
export function createIngestionProcessor(ingestion: IngestionService): Processor {
  return async (job) => {
    if (job.name !== JOB_NAMES.ingestVersion)
      throw new UnrecoverableError(`Unknown ingestion job: ${job.name}`);
    const { versionId } = job.data as IngestVersionPayload;
    try {
      await ingestion.ingestVersion(versionId);
    } catch (err) {
      if (err instanceof ParseError) {
        await ingestion.markFailed(versionId, err.code, err.message);
        throw new UnrecoverableError(err.code);
      }
      if (err instanceof AppError && err.code === 'SERVICE_NOT_CONFIGURED') {
        logger.error({ versionId, err: err.message }, 'ingestion is not configured');
        await ingestion.markFailed(
          versionId,
          'NOT_AVAILABLE',
          'Document processing is not available right now.',
        );
        throw new UnrecoverableError(err.code);
      }
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (lastAttempt) await ingestion.markFailed(versionId, 'PROCESSING_FAILED', GENERIC);
      throw err;
    }
  };
}
