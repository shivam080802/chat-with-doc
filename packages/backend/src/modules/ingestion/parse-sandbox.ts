import { Worker } from 'node:worker_threads';
import type { DocumentFormat } from '../documents/document-version.entity.js';
import { ParseError, type ParsedDocument } from './parsed-document.js';

export interface SandboxOptions {
  format: DocumentFormat;
  bytes: Uint8Array;
  filename: string;
  limits: { maxPages: number; maxCells: number };
  memoryMb: number;
  timeoutMs: number;
}

type WorkerReply = { ok: true; doc: ParsedDocument } | { ok: false; code: string; message: string };

// Compiled code runs parse-worker.js; under tsx (development) the source file is loaded and
// the thread inherits tsx's loader through execArgv.
const WORKER_URL = new URL(
  import.meta.url.endsWith('.ts') ? './parse-worker.ts' : './parse-worker.js',
  import.meta.url,
);

/**
 * Parses a file in a separate thread with a heap cap and a wall-clock timeout, so a zip bomb,
 * a pathological PDF or a runaway regex kills that thread instead of the worker process.
 * Failures come back as `ParseError`s with user-safe messages.
 */
export function parseInSandbox(opts: SandboxOptions): Promise<ParsedDocument> {
  return new Promise((resolve, reject) => {
    // The bytes are copied into the thread's input; the caller keeps its buffer.
    const worker = new Worker(WORKER_URL, {
      workerData: {
        format: opts.format,
        bytes: opts.bytes,
        filename: opts.filename,
        limits: opts.limits,
      },
      resourceLimits: { maxOldGenerationSizeMb: opts.memoryMb, stackSizeMb: 8 },
      // Library console output could quote document text: it is read and discarded.
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => {
      finish(() =>
        reject(
          new ParseError(
            'TIMEOUT',
            'This file took too long to read. It may be too large or too complex.',
          ),
        ),
      );
    }, opts.timeoutMs);

    worker.once('message', (reply: WorkerReply) => {
      finish(() =>
        reply.ok ? resolve(reply.doc) : reject(new ParseError(reply.code, reply.message)),
      );
    });
    worker.once('error', (err: Error & { code?: string }) => {
      finish(() =>
        reject(
          err.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new ParseError(
                'TOO_COMPLEX',
                'This file needs too much memory to read. Try splitting it into smaller files.',
              )
            : new ParseError('UNREADABLE', 'This file could not be read. It may be damaged.'),
        ),
      );
    });
    worker.once('exit', () => {
      finish(() =>
        reject(new ParseError('UNREADABLE', 'This file could not be read. It may be damaged.')),
      );
    });
  });
}
