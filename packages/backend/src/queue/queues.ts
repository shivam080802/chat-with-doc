import { Queue } from 'bullmq';
import { bullConnectionOptions } from './connection.js';

export const QUEUE_NAMES = {
  /** Infrastructure checks (`ping`). */
  system: 'system',
  /** Parse -> chunk -> embed -> store (Phase 2). */
  ingestion: 'ingestion',
  /** Remove stored files after a delete commits (Phase 3). */
  fileCleanup: 'file-cleanup',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface SystemPingPayload {
  sentAt: string;
}

export interface SystemPingResult {
  pong: true;
  receivedAt: string;
}

export function createQueue(name: QueueName): Queue {
  return new Queue(name, {
    connection: bullConnectionOptions(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: { age: 3_600, count: 1_000 },
      removeOnFail: { age: 7 * 24 * 3_600 },
    },
  });
}
