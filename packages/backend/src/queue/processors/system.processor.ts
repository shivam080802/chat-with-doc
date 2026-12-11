import { UnrecoverableError, type Processor } from 'bullmq';
import { dataSource } from '../../database/data-source.js';
import { logger } from '../../lib/logger.js';
import { createAuthService } from '../../modules/auth/auth.service.js';
import { JOB_NAMES, type SystemPingResult } from '../queues.js';

/** Infrastructure jobs: `ping` proves API -> Redis -> worker; `auth-cleanup` prunes expired tokens. */
export const systemProcessor: Processor = async (job) => {
  if (job.name === 'ping') {
    const result: SystemPingResult = { pong: true, receivedAt: new Date().toISOString() };
    return result;
  }
  if (job.name === JOB_NAMES.authCleanup) {
    // Cleanup never sends mail, so the mailer is a no-op.
    const auth = createAuthService({ dataSource, mailer: { send: async () => undefined } });
    const removed = await auth.cleanupExpiredTokens();
    logger.info(removed, 'expired auth tokens removed');
    return removed;
  }
  // Retrying an unknown job type can never succeed.
  throw new UnrecoverableError(`Unknown system job: ${job.name}`);
};
