import type { Readable } from 'node:stream';
import { Not, type DataSource } from 'typeorm';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import type { EmbeddingProvider } from '../../providers/embedding/types.js';
import type { FileStorage } from '../../providers/storage/types.js';
import { Document } from '../documents/document.entity.js';
import { DocumentVersion, type VersionStatus } from '../documents/document-version.entity.js';
import { chunkDocument } from './chunker.js';
import { deleteVersionChunks, insertChunks, publishVersion } from './chunk-store.js';
import { embedChunks } from './embed.js';
import { parseInSandbox } from './parse-sandbox.js';
import { ParseError } from './parsed-document.js';

/** Spreadsheet cells read per file: bounds memory and chunk count for huge sheets. */
const MAX_CELLS = 500_000;

export interface IngestionDeps {
  dataSource: DataSource;
  /** Resolved on first use, so a worker without keys still boots (the job then fails clearly). */
  storage: () => FileStorage;
  embedder: () => EmbeddingProvider;
}

export interface IngestionService {
  /**
   * Parse → chunk → embed → store → publish for one version. Idempotent: a ready version is
   * left alone, and chunks from an interrupted attempt are removed first. Throws `ParseError`
   * for problems with the file itself (not worth retrying).
   */
  ingestVersion(versionId: string): Promise<void>;
  /**
   * Marks a version failed with a user-safe reason and removes its partial chunks. A version
   * that is already ready is left alone. Returns whether the version was marked.
   */
  markFailed(versionId: string, code: string, message: string): Promise<boolean>;
}

/** Reads a stored file into memory, failing past `limitBytes`. */
export async function readAll(stream: Readable, limitBytes: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of stream) {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part as Uint8Array);
    size += buf.length;
    if (size > limitBytes)
      throw new ParseError('TOO_LARGE', 'This file is larger than the upload limit.');
    parts.push(buf);
  }
  return new Uint8Array(Buffer.concat(parts, size));
}

export function createIngestionService(deps: IngestionDeps): IngestionService {
  const { dataSource } = deps;
  const versions = () => dataSource.getRepository(DocumentVersion);

  const setStatus = (id: string, status: VersionStatus) => versions().update({ id }, { status });

  return {
    async ingestVersion(versionId) {
      const version = await versions().findOneBy({ id: versionId });
      if (!version) {
        logger.info({ versionId }, 'ingestion skipped: version no longer exists');
        return;
      }
      if (version.status === 'ready') return;
      const document = await dataSource
        .getRepository(Document)
        .findOneBy({ id: version.documentId, userId: version.userId });
      if (!document) return;

      const started = performance.now();
      const scope = { versionId, documentId: version.documentId, userId: version.userId };
      await deleteVersionChunks(dataSource.manager, versionId);
      await setStatus(versionId, 'parsing');

      const bytes = await readAll(
        await deps.storage().getStream(version.storageKey),
        env.MAX_UPLOAD_MB * 1024 * 1024,
      );
      const parsed = await parseInSandbox({
        format: version.format,
        bytes,
        filename: version.filename,
        limits: { maxPages: env.MAX_PAGES, maxCells: MAX_CELLS },
        memoryMb: env.PARSE_MEMORY_MB,
        timeoutMs: env.PARSE_TIMEOUT_SECONDS * 1000,
      });
      const parsedMs = performance.now() - started;

      const drafts = chunkDocument(parsed, parsed.title || document.title);
      if (drafts.length === 0)
        throw new ParseError('NO_TEXT', 'No text could be extracted from this file.');

      await setStatus(versionId, 'embedding');
      const embedder = deps.embedder();
      const { chunks, reused, embedded } = await embedChunks({
        manager: dataSource.manager,
        userId: version.userId,
        drafts,
        provider: embedder,
        batchSize: env.EMBEDDING_BATCH_SIZE,
      });
      await insertChunks(dataSource.manager, { ...scope, embeddingModel: embedder.model }, chunks);
      const published = await publishVersion(dataSource.manager, {
        ...scope,
        chunkCount: chunks.length,
        pageCount: parsed.pageCount ?? null,
        warnings: parsed.warnings,
        parser: parsed.parser,
      });

      // Counts and timings only: never document text.
      logger.info(
        {
          versionId,
          format: version.format,
          parser: parsed.parser,
          blocks: parsed.blocks.length,
          chunks: chunks.length,
          reused,
          embedded,
          warnings: parsed.warnings.map((w) => w.code),
          published,
          parseMs: Math.round(parsedMs),
          totalMs: Math.round(performance.now() - started),
        },
        'version ingested',
      );
    },

    async markFailed(versionId, code, message) {
      return dataSource.transaction(async (tx) => {
        const result = await tx
          .getRepository(DocumentVersion)
          .update(
            { id: versionId, status: Not('ready') },
            { status: 'failed', errorCode: code, errorMessage: message },
          );
        if (!result.affected) return false;
        await deleteVersionChunks(tx, versionId);
        return true;
      });
    },
  };
}
