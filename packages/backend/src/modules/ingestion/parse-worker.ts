import { parentPort, workerData } from 'node:worker_threads';
import type { DocumentFormat } from '../documents/document-version.entity.js';
import { ParseError, type ParserInput } from './parsed-document.js';
import { parsers } from './parsers/index.js';

/**
 * Entry point of the parse sandbox thread (see `parse-sandbox.ts`). Runs one parser on one
 * file and posts the result back. Imports nothing that reads configuration or opens
 * connections.
 */
interface Job extends ParserInput {
  format: DocumentFormat;
}

const job = workerData as Job;

parsers[job.format](job)
  .then((doc) => parentPort?.postMessage({ ok: true, doc }))
  .catch((err: unknown) => {
    if (err instanceof ParseError) {
      parentPort?.postMessage({ ok: false, code: err.code, message: err.message });
    } else {
      // Library errors can quote document content: only the type of failure crosses back.
      parentPort?.postMessage({
        ok: false,
        code: 'UNREADABLE',
        message: 'This file could not be read. It may be damaged.',
      });
    }
  });
