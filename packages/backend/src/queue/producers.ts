import type { Queue } from 'bullmq';
import { logger } from '../lib/logger.js';
import type { PasswordResetMailer } from '../modules/auth/auth.service.js';
import {
  createQueue,
  JOB_NAMES,
  QUEUE_NAMES,
  type DeleteFilesPayload,
  type IngestVersionPayload,
  type PasswordResetEmailPayload,
} from './queues.js';

let emailQueue: Queue | undefined;
let ingestionQueue: Queue | undefined;
let fileCleanupQueue: Queue | undefined;

function getEmailQueue(): Queue {
  emailQueue ??= createQueue(QUEUE_NAMES.email, { failFast: true });
  return emailQueue;
}

/** Hands the reset email to the worker so the request never waits on SMTP. */
export const queuedPasswordResetMailer: PasswordResetMailer = {
  async send(to, link) {
    const payload: PasswordResetEmailPayload = { to, link };
    await getEmailQueue().add(JOB_NAMES.passwordResetEmail, payload, {
      // The payload holds a one-time link: keep it in Redis no longer than needed.
      removeOnComplete: true,
      removeOnFail: { age: 3_600 },
    });
    logger.info('password reset email queued');
  },
};

/** Queues ingestion of an uploaded version. The job id is the version id, so it is never queued twice. */
export async function enqueueIngestion(versionId: string): Promise<void> {
  ingestionQueue ??= createQueue(QUEUE_NAMES.ingestion, { failFast: true });
  const payload: IngestVersionPayload = { versionId };
  await ingestionQueue.add(JOB_NAMES.ingestVersion, payload, { jobId: versionId });
}

/**
 * Queues removal of a deleted document's stored files. Deleting an object that is already
 * gone succeeds, so retries are safe; many attempts with backoff ride out storage outages.
 */
export async function enqueueFileCleanup(documentId: string, storageKeys: string[]): Promise<void> {
  if (storageKeys.length === 0) return;
  fileCleanupQueue ??= createQueue(QUEUE_NAMES.fileCleanup, { failFast: true });
  const payload: DeleteFilesPayload = { documentId, storageKeys };
  await fileCleanupQueue.add(JOB_NAMES.deleteFiles, payload, {
    jobId: `delete-${documentId}`,
    attempts: 12,
    backoff: { type: 'exponential', delay: 5_000 },
  });
}

export async function closeQueues(): Promise<void> {
  const queues = [emailQueue, ingestionQueue, fileCleanupQueue];
  emailQueue = undefined;
  ingestionQueue = undefined;
  fileCleanupQueue = undefined;
  await Promise.all(queues.map((q) => q?.close()));
}
