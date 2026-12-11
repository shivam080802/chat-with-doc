import type { Queue } from 'bullmq';
import { logger } from '../lib/logger.js';
import type { PasswordResetMailer } from '../modules/auth/auth.service.js';
import {
  createQueue,
  JOB_NAMES,
  QUEUE_NAMES,
  type IngestVersionPayload,
  type PasswordResetEmailPayload,
} from './queues.js';

let emailQueue: Queue | undefined;
let ingestionQueue: Queue | undefined;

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

export async function closeQueues(): Promise<void> {
  const queues = [emailQueue, ingestionQueue];
  emailQueue = undefined;
  ingestionQueue = undefined;
  await Promise.all(queues.map((q) => q?.close()));
}
