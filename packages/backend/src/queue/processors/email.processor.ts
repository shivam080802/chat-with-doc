import { UnrecoverableError, type Processor } from 'bullmq';
import { env } from '../../config/env.js';
import { passwordResetEmail } from '../../modules/auth/password-reset.email.js';
import { EmailRejectedError, type EmailSender } from '../../providers/email/types.js';
import { JOB_NAMES, type PasswordResetEmailPayload } from '../queues.js';

/** Sends queued emails. Retries (with backoff, see `createQueue`) are handled by BullMQ. */
export function createEmailProcessor(sender: EmailSender): Processor {
  return async (job) => {
    if (job.name === JOB_NAMES.passwordResetEmail) {
      const { to, link } = job.data as PasswordResetEmailPayload;
      try {
        await sender.send(passwordResetEmail(to, link, env.PASSWORD_RESET_TTL_MINUTES));
      } catch (err) {
        // A refusal that a retry cannot fix fails the job at once instead of retrying it.
        if (err instanceof EmailRejectedError) throw new UnrecoverableError(err.message);
        throw err;
      }
      return;
    }
    throw new UnrecoverableError(`Unknown email job: ${job.name}`);
  };
}
