import type { Queue } from 'bullmq';
import { logger } from '../lib/logger.js';
import type { PasswordResetMailer } from '../modules/auth/auth.service.js';
import { createQueue, JOB_NAMES, QUEUE_NAMES, type PasswordResetEmailPayload } from './queues.js';

let emailQueue: Queue | undefined;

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

export async function closeQueues(): Promise<void> {
  const queue = emailQueue;
  emailQueue = undefined;
  await queue?.close();
}
