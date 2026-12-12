import { Queue } from 'bullmq';
import { bullConnectionOptions } from './connection.js';

export const QUEUE_NAMES = {
  /** Infrastructure jobs: `ping`, token cleanup, the stuck-ingestion sweep. */
  system: 'system',
  /** Transactional email (password reset). */
  email: 'email',
  /** Parse -> chunk -> embed -> store (Phase 2). */
  ingestion: 'ingestion',
  /** Remove stored files after a delete commits (Phase 5). */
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

export interface PasswordResetEmailPayload {
  to: string;
  /** One-time link. Lives in Redis only until the job completes (or an hour after it fails). */
  link: string;
}

export const JOB_NAMES = {
  passwordResetEmail: 'password-reset',
  authCleanup: 'auth-cleanup',
  ingestionSweep: 'ingestion-sweep',
  ingestVersion: 'ingest-version',
  deleteFiles: 'delete-files',
} as const;

/** Ids only: the file stays in storage and the text never travels through Redis. */
export interface IngestVersionPayload {
  versionId: string;
}

/** Storage keys (`{userId}/{versionId}`) of a deleted document: ids only. */
export interface DeleteFilesPayload {
  documentId: string;
  storageKeys: string[];
}

/**
 * `failFast` is for producers inside request handlers: without it a Redis outage would make
 * `add()` wait forever instead of rejecting.
 */
export function createQueue(name: QueueName, options: { failFast?: boolean } = {}): Queue {
  return new Queue(name, {
    connection: {
      ...bullConnectionOptions(),
      ...(options.failFast ? { enableOfflineQueue: false } : {}),
    },
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
      removeOnComplete: { age: 3_600, count: 1_000 },
      removeOnFail: { age: 7 * 24 * 3_600 },
    },
  });
}
