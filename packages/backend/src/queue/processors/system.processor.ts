import { UnrecoverableError, type Processor } from 'bullmq';
import type { SystemPingResult } from '../queues.js';

/** Proves the API -> Redis -> worker path end to end. */
export const systemProcessor: Processor = async (job) => {
  if (job.name === 'ping') {
    const result: SystemPingResult = { pong: true, receivedAt: new Date().toISOString() };
    return result;
  }
  // Retrying an unknown job type can never succeed.
  throw new UnrecoverableError(`Unknown system job: ${job.name}`);
};
