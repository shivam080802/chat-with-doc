import { UnrecoverableError, type Processor, type Queue } from 'bullmq';
import { dataSource } from '../../database/data-source.js';
import { logger } from '../../lib/logger.js';
import { createAuthService } from '../../modules/auth/auth.service.js';
import type { IngestionService } from '../../modules/ingestion/ingest.service.js';
import { JOB_NAMES, type SystemPingResult } from '../queues.js';

/** A version untouched this long while "processing" is checked against its job. */
const STUCK_AFTER_MINUTES = 15;
const SWEEP_BATCH = 200;
/** Job states in which the version will still be processed: leave those alone. */
const PENDING_STATES = new Set(['active', 'waiting', 'waiting-children', 'delayed', 'prioritized']);

export interface SystemProcessorDeps {
  ingestion: IngestionService;
  ingestionQueue: Queue;
}

/**
 * Infrastructure jobs: `ping` proves API -> Redis -> worker; `auth-cleanup` prunes expired
 * tokens; `ingestion-sweep` fails versions whose job is gone or failed without saying so.
 */
export function createSystemProcessor(deps: SystemProcessorDeps): Processor {
  return async (job) => {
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
    if (job.name === JOB_NAMES.ingestionSweep) return sweepStuckVersions(deps);
    // Retrying an unknown job type can never succeed.
    throw new UnrecoverableError(`Unknown system job: ${job.name}`);
  };
}

/**
 * A job that stalls past BullMQ's limit, or a worker killed between the last attempt and
 * `markFailed`, leaves a version "processing" forever, holding the user's processing quota.
 * The job id is the version id, so the job's own state says whether anything will still
 * happen; when nothing will, the version is failed with a retryable message.
 */
async function sweepStuckVersions({ ingestion, ingestionQueue }: SystemProcessorDeps) {
  const rows = (await dataSource.query(
    `SELECT id FROM document_versions
      WHERE status IN ('uploaded', 'parsing', 'embedding')
        AND updated_at < now() - make_interval(mins => $1)
      ORDER BY updated_at LIMIT $2`,
    [STUCK_AFTER_MINUTES, SWEEP_BATCH],
  )) as { id: string }[];

  let failed = 0;
  for (const { id } of rows) {
    const queued = await ingestionQueue.getJob(id);
    const state = queued ? await queued.getState() : 'missing';
    if (PENDING_STATES.has(state)) continue;
    const marked = await ingestion.markFailed(
      id,
      'PROCESSING_FAILED',
      'We could not process this file. Please try uploading it again.',
    );
    if (marked) {
      failed += 1;
      logger.warn({ versionId: id, jobState: state }, 'stuck version marked failed');
    }
  }
  // Backlog visibility: one line every sweep with the ingestion queue's depth.
  const queue = await ingestionQueue.getJobCounts('waiting', 'active', 'delayed', 'failed');
  logger.info({ checked: rows.length, failed, queue }, 'ingestion sweep');
  return { checked: rows.length, failed };
}
