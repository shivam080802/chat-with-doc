import { UnrecoverableError, type Processor } from 'bullmq';
import { logger } from '../../lib/logger.js';
import type { FileStorage } from '../../providers/storage/types.js';
import { JOB_NAMES, type DeleteFilesPayload } from '../queues.js';

/**
 * Removes the stored files of a deleted document (PRD rule 6). Runs after the database
 * delete has committed; deleting a missing object succeeds, so a retry after a partial run
 * is safe. Keys are checked to look like `{userId}/{versionId}` before anything is deleted.
 */
export function createFileCleanupProcessor(storage: () => FileStorage): Processor {
  const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;
  return async (job) => {
    if (job.name !== JOB_NAMES.deleteFiles)
      throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const { documentId, storageKeys } = job.data as DeleteFilesPayload;
    const keys = storageKeys.filter((key) => KEY.test(key));
    const results = await Promise.allSettled(keys.map((key) => storage().delete(key)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) {
      // Retried with backoff; the deletes that succeeded are no-ops next time.
      throw new Error(`${failed} of ${keys.length} files could not be deleted`);
    }
    logger.info({ documentId, files: keys.length }, 'document files deleted');
  };
}
