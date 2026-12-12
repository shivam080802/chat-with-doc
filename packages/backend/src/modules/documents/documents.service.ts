import type { Redis } from 'ioredis';
import { In, type DataSource } from 'typeorm';
import { env } from '../../config/env.js';
import { AppError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { FileStorage } from '../../providers/storage/types.js';
import type { ChunkKind, ChunkLocation } from './chunk.entity.js';
import { Document } from './document.entity.js';
import {
  DocumentVersion,
  type DocumentFormat,
  type IngestionWarning,
  type VersionStatus,
} from './document-version.entity.js';
import type { Readable } from 'node:stream';
import { readAll } from '../ingestion/ingest.service.js';
import { parseInSandbox } from '../ingestion/parse-sandbox.js';
import { ParseError } from '../ingestion/parsed-document.js';
import { buildPreview, FILE_PREVIEW_FORMATS, type DocumentPreviewDto } from './preview.js';
import type { StoredUpload } from './upload-storage.js';

export interface DocumentVersionDto {
  id: string;
  versionNo: number;
  filename: string;
  format: DocumentFormat;
  sizeBytes: number;
  status: VersionStatus;
  /** User-safe reason when `status` is `failed`. */
  error: { code: string; message: string } | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: IngestionWarning[];
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDto {
  id: string;
  title: string;
  /** The version answers come from; null until the first version is ready. */
  currentVersion: DocumentVersionDto | null;
  /** The newest version (the one being processed, or the current one). */
  latestVersion: DocumentVersionDto;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailDto extends DocumentDto {
  /** All versions, newest first. */
  versions: DocumentVersionDto[];
}

export interface ChunkDto {
  id: string;
  ordinal: number;
  kind: ChunkKind;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  location: ChunkLocation;
  text: string;
  tokenCount: number;
}

export interface ChunkPageDto {
  total: number;
  offset: number;
  limit: number;
  items: ChunkDto[];
}

export interface DocumentsServiceDeps {
  dataSource: DataSource;
  storage: () => FileStorage;
  redis: () => Redis;
  enqueueIngestion: (versionId: string) => Promise<void>;
  /** Removes stored files after a delete has committed (retried by the worker). */
  enqueueFileCleanup: (documentId: string, storageKeys: string[]) => Promise<void>;
}

const PROCESSING: VersionStatus[] = ['uploaded', 'parsing', 'embedding'];
const UPLOADS_PER_HOUR = 60;
export const SIGNED_URL_SECONDS = 300;
/**
 * Reading views parse the file in the API process's sandbox thread: smaller caps than
 * ingestion (whose worker has its own memory budget), and at most two at a time per process.
 */
const PREVIEW = { memoryMb: 192, timeoutMs: 60_000, maxCells: 100_000, concurrent: 2 };
let previewsRunning = 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toVersionDto = (v: DocumentVersion): DocumentVersionDto => ({
  id: v.id,
  versionNo: v.versionNo,
  filename: v.filename,
  format: v.format,
  sizeBytes: Number(v.sizeBytes),
  status: v.status,
  error:
    v.status === 'failed' && v.errorCode
      ? { code: v.errorCode, message: v.errorMessage ?? '' }
      : null,
  pageCount: v.pageCount,
  chunkCount: v.chunkCount,
  warnings: v.warnings,
  isCurrent: v.isCurrent,
  createdAt: v.createdAt.toISOString(),
  updatedAt: v.updatedAt.toISOString(),
});

/** Title from the filename: extension dropped, separators turned into spaces. */
const titleFromFilename = (name: string) =>
  name
    .replace(/\.[A-Za-z0-9]+$/, '')
    .replace(/[_]+/g, ' ')
    .trim()
    .slice(0, 200) || 'Untitled';

export function createDocumentsService(deps: DocumentsServiceDeps) {
  const { dataSource } = deps;
  const documents = () => dataSource.getRepository(Document);
  const versions = () => dataSource.getRepository(DocumentVersion);

  const toDto = (doc: Document, docVersions: DocumentVersion[]): DocumentDto => {
    const latest = docVersions[0];
    if (!latest) throw new NotFoundError('Document not found');
    const current = docVersions.find((v) => v.id === doc.currentVersionId) ?? null;
    return {
      id: doc.id,
      title: doc.title,
      currentVersion: current ? toVersionDto(current) : null,
      latestVersion: toVersionDto(latest),
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    };
  };

  /** Foreign and unknown ids look the same: 404. */
  async function ownDocument(userId: string, documentId: string): Promise<Document> {
    if (!UUID.test(documentId)) throw new NotFoundError('Document not found');
    const doc = await documents().findOneBy({ id: documentId, userId });
    if (!doc) throw new NotFoundError('Document not found');
    return doc;
  }

  async function versionsOf(userId: string, documentIds: string[]): Promise<DocumentVersion[]> {
    if (documentIds.length === 0) return [];
    return versions().find({
      where: { userId, documentId: In(documentIds) },
      order: { versionNo: 'DESC' },
    });
  }

  return {
    /**
     * Quotas and the upload rate, checked before a byte is stored. Counts can race by one
     * upload under concurrency, which is acceptable for limits of this kind.
     */
    async beforeUpload(userId: string, documentId: string | null = null): Promise<void> {
      // A new version needs an existing document of this user: 404 before any byte is stored.
      if (documentId) await ownDocument(userId, documentId);

      try {
        const key = `rl:upload:user:${userId}`;
        const redis = deps.redis();
        const count = await redis.incr(key);
        if (count === 1) await redis.expire(key, 3_600);
        if (count > UPLOADS_PER_HOUR)
          throw new AppError('RATE_LIMITED', 429, 'Too many uploads. Please try again later.');
      } catch (err) {
        if (err instanceof AppError) throw err;
        logger.warn(
          { err: err instanceof Error ? err.message : 'unknown' },
          'upload rate check skipped (Redis unavailable)',
        );
      }

      const docCount = documentId ? 0 : await documents().countBy({ userId });
      if (docCount >= env.MAX_DOCUMENTS_PER_USER) {
        throw new AppError(
          'QUOTA_EXCEEDED',
          403,
          `You can keep up to ${env.MAX_DOCUMENTS_PER_USER} documents. Delete some to upload more.`,
        );
      }
      const processing = await versions().countBy({ userId, status: In(PROCESSING) });
      if (processing >= env.MAX_PROCESSING_PER_USER) {
        throw new AppError(
          'TOO_MANY_PROCESSING',
          429,
          'Several of your files are still processing. Wait for them to finish, then upload more.',
        );
      }
      const rows = (await dataSource.query(
        'SELECT COALESCE(SUM(size_bytes), 0)::bigint AS used FROM document_versions WHERE user_id = $1',
        [userId],
      )) as { used: string }[];
      if (Number(rows[0]?.used ?? 0) >= env.MAX_STORAGE_MB_PER_USER * 1024 * 1024) {
        throw new AppError(
          'QUOTA_EXCEEDED',
          403,
          `Your storage limit of ${env.MAX_STORAGE_MB_PER_USER} MB is used up. Delete some documents to upload more.`,
        );
      }
    },

    /**
     * Records a stored upload and queues its ingestion. It becomes a new version of
     * `documentId` when given, or of the user's document whose latest file has the same name
     * (PRD: re-uploading creates a new version); otherwise a new document. The new version
     * becomes current only once it is processed. The same file uploaded again is a 409
     * pointing at the document that has it.
     */
    async createFromUpload(
      userId: string,
      upload: StoredUpload,
      options: { title?: string; documentId?: string } = {},
    ): Promise<DocumentDto> {
      const discard = () =>
        deps
          .storage()
          .delete(upload.storageKey)
          .catch(() => undefined);

      // Until the version row is committed, the stored object belongs to nobody: any failure
      // (duplicate, foreign target, database error) removes it instead of orphaning it.
      const register = async () => {
        const existing = await versions().findOne({
          where: { userId, sha256: upload.sha256 },
          order: { createdAt: 'ASC' },
        });
        if (existing) {
          const same = options.documentId === existing.documentId;
          throw new AppError(
            'DUPLICATE_DOCUMENT',
            409,
            same
              ? 'This file is the same as a version you already uploaded.'
              : 'You have already uploaded this file.',
            { documentId: existing.documentId },
          );
        }

        let targetId: string | null = null;
        if (options.documentId) {
          targetId = (await ownDocument(userId, options.documentId)).id;
        } else {
          const rows = (await dataSource.query(
            `SELECT v.document_id FROM document_versions v
              WHERE v.user_id = $1 AND lower(v.filename) = lower($2)
              ORDER BY v.created_at DESC LIMIT 1`,
            [userId, upload.originalname.slice(0, 255)],
          )) as { document_id: string }[];
          targetId = rows[0]?.document_id ?? null;
        }

        return dataSource.transaction(async (tx) => {
          let doc: Document;
          let versionNo = 1;
          if (targetId) {
            // Row lock: concurrent uploads to one document get distinct version numbers.
            await tx.query('SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE', [
              targetId,
              userId,
            ]);
            const locked = await tx.getRepository(Document).findOneBy({ id: targetId, userId });
            if (!locked) throw new NotFoundError('Document not found');
            const [{ max }] = (await tx.query(
              'SELECT COALESCE(MAX(version_no), 0)::int AS max FROM document_versions WHERE document_id = $1 AND user_id = $2',
              [targetId, userId],
            )) as [{ max: number }];
            versionNo = max + 1;
            if (options.title?.trim()) locked.title = options.title.trim();
            locked.updatedAt = new Date();
            doc = await tx.save(locked);
          } else {
            doc = await tx.save(
              tx.create(Document, {
                userId,
                title: options.title?.trim() || titleFromFilename(upload.originalname),
              }),
            );
          }
          const version = await tx.save(
            tx.create(DocumentVersion, {
              id: upload.versionId,
              documentId: doc.id,
              userId,
              versionNo,
              filename: upload.originalname.slice(0, 255),
              mime: upload.detectedMime,
              format: upload.format,
              sizeBytes: String(upload.size),
              storageKey: upload.storageKey,
              sha256: upload.sha256,
              status: 'uploaded',
              warnings: [],
              isCurrent: false,
            }),
          );
          return { doc, version };
        });
      };
      let created: Awaited<ReturnType<typeof register>>;
      try {
        created = await register();
      } catch (err) {
        await discard();
        throw err;
      }
      const { doc, version } = created;

      try {
        await deps.enqueueIngestion(version.id);
      } catch (err) {
        // Without a queued job the version would wait forever: undo and report.
        if (version.versionNo === 1) await documents().delete({ id: doc.id, userId });
        else await versions().delete({ id: version.id, userId });
        await discard();
        logger.error(
          { err: err instanceof Error ? err.message : 'unknown' },
          'could not queue ingestion',
        );
        throw new AppError(
          'SERVICE_UNAVAILABLE',
          503,
          'Uploads are temporarily unavailable. Please try again shortly.',
        );
      }
      logger.info(
        {
          documentId: doc.id,
          versionId: version.id,
          versionNo: version.versionNo,
          format: upload.format,
          size: upload.size,
        },
        'document uploaded',
      );
      return toDto(doc, await versionsOf(userId, [doc.id]));
    },

    /**
     * Deletes a document permanently (PRD rule 6): one transaction removes the document, all
     * versions and chunks (with their embeddings, by cascade) and its place in conversation
     * scopes; the stored files are removed after commit by a retried job. Answers that cited
     * it keep only ids, which now resolve to "source removed".
     */
    async remove(userId: string, documentId: string): Promise<void> {
      if (!UUID.test(documentId)) throw new NotFoundError('Document not found');
      const keys = await dataSource.transaction(async (tx) => {
        const locked = (await tx.query(
          'SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [documentId, userId],
        )) as { id: string }[];
        if (locked.length === 0) throw new NotFoundError('Document not found');
        const rows = (await tx.query(
          'SELECT storage_key FROM document_versions WHERE document_id = $1 AND user_id = $2',
          [documentId, userId],
        )) as { storage_key: string }[];
        // A conversation limited to this document keeps an empty scope (it does not silently
        // widen to every document).
        await tx.query(
          `UPDATE conversations SET document_ids = array_remove(document_ids, $1::uuid)
            WHERE user_id = $2 AND $1::uuid = ANY(document_ids)`,
          [documentId, userId],
        );
        await tx.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [
          documentId,
          userId,
        ]);
        return rows.map((r) => r.storage_key);
      });

      try {
        await deps.enqueueFileCleanup(documentId, keys);
      } catch (err) {
        // The rows are gone; the objects are unreachable (private bucket, no rows point at
        // them) until a cleanup runs. Logged with ids only.
        logger.error(
          {
            documentId,
            files: keys.length,
            err: err instanceof Error ? err.message : 'unknown',
          },
          'could not queue file cleanup after delete',
        );
      }
      logger.info({ documentId, files: keys.length }, 'document deleted');
    },

    async list(userId: string): Promise<DocumentDto[]> {
      const docs = await documents().find({ where: { userId }, order: { updatedAt: 'DESC' } });
      const all = await versionsOf(
        userId,
        docs.map((d) => d.id),
      );
      return docs
        .map((d) => ({ doc: d, vs: all.filter((v) => v.documentId === d.id) }))
        .filter(({ vs }) => vs.length > 0)
        .map(({ doc, vs }) => toDto(doc, vs));
    },

    async get(userId: string, documentId: string): Promise<DocumentDetailDto> {
      const doc = await ownDocument(userId, documentId);
      const vs = await versionsOf(userId, [doc.id]);
      return { ...toDto(doc, vs), versions: vs.map(toVersionDto) };
    },

    /** The current version's chunks, in reading order: "how was my document read". */
    async chunks(
      userId: string,
      documentId: string,
      offset: number,
      limit: number,
    ): Promise<ChunkPageDto> {
      const doc = await ownDocument(userId, documentId);
      if (!doc.currentVersionId) return { total: 0, offset, limit, items: [] };
      const params = [userId, doc.currentVersionId];
      const totalRows = (await dataSource.query(
        'SELECT count(*)::int AS n FROM chunks WHERE user_id = $1 AND version_id = $2',
        params,
      )) as {
        n: number;
      }[];
      const rows = (await dataSource.query(
        `SELECT id, ordinal, kind, section_path, page_start, page_end, location, text, token_count
           FROM chunks WHERE user_id = $1 AND version_id = $2
          ORDER BY ordinal OFFSET $3 LIMIT $4`,
        [...params, offset, limit],
      )) as {
        id: string;
        ordinal: number;
        kind: ChunkKind;
        section_path: string;
        page_start: number | null;
        page_end: number | null;
        location: ChunkLocation;
        text: string;
        token_count: number;
      }[];
      return {
        total: totalRows[0]?.n ?? 0,
        offset,
        limit,
        items: rows.map((r) => ({
          id: r.id,
          ordinal: r.ordinal,
          kind: r.kind,
          sectionPath: r.section_path,
          pageStart: r.page_start,
          pageEnd: r.page_end,
          location: r.location,
          text: r.text,
          tokenCount: r.token_count,
        })),
      };
    },

    /**
     * Short-lived signed URL for an original file: the given version, else the current one,
     * else the newest.
     */
    async fileUrl(userId: string, documentId: string, versionId?: string): Promise<string> {
      const version = await pickVersion(userId, documentId, versionId);
      return deps.storage().signedUrl(version.storageKey, {
        expiresInSeconds: SIGNED_URL_SECONDS,
        filename: version.filename,
      });
    },

    /**
     * What the in-app preview shows: for a PDF, a pointer to the original bytes (the browser
     * renders it); for other formats, a reading view from the same parser as the index.
     */
    async preview(
      userId: string,
      documentId: string,
      versionId?: string,
    ): Promise<DocumentPreviewDto> {
      const version = await pickVersion(userId, documentId, versionId);
      const base = {
        versionId: version.id,
        versionNo: version.versionNo,
        filename: version.filename,
        format: version.format,
      };
      if (FILE_PREVIEW_FORMATS.has(version.format)) {
        return { ...base, mode: 'file', sections: [], truncated: false };
      }
      if (previewsRunning >= PREVIEW.concurrent) {
        throw new AppError('PREVIEW_BUSY', 503, 'Previews are busy. Try again in a moment.');
      }
      previewsRunning += 1;
      try {
        const bytes = await readAll(
          await deps.storage().getStream(version.storageKey),
          env.MAX_UPLOAD_MB * 1024 * 1024,
        );
        const parsed = await parseInSandbox({
          format: version.format,
          bytes,
          filename: version.filename,
          limits: { maxPages: env.MAX_PAGES, maxCells: PREVIEW.maxCells },
          memoryMb: Math.min(env.PARSE_MEMORY_MB, PREVIEW.memoryMb),
          timeoutMs: PREVIEW.timeoutMs,
        });
        return { ...base, mode: 'blocks', ...buildPreview(parsed) };
      } catch (err) {
        if (err instanceof ParseError) {
          throw new AppError('PREVIEW_UNAVAILABLE', 422, `No preview: ${err.message}`);
        }
        throw err;
      } finally {
        previewsRunning -= 1;
      }
    },

    /** The original bytes of a version, streamed, for the in-app viewer. */
    async content(
      userId: string,
      documentId: string,
      versionId?: string,
    ): Promise<{ stream: Readable; mime: string; filename: string; size: number }> {
      const version = await pickVersion(userId, documentId, versionId);
      return {
        stream: await deps.storage().getStream(version.storageKey),
        mime: version.mime,
        filename: version.filename,
        size: Number(version.sizeBytes),
      };
    },
  };

  /** The given version, else the current one, else the newest; 404 if not the user's. */
  async function pickVersion(
    userId: string,
    documentId: string,
    versionId?: string,
  ): Promise<DocumentVersion> {
    const doc = await ownDocument(userId, documentId);
    const vs = await versionsOf(userId, [doc.id]);
    const version = versionId
      ? vs.find((v) => v.id === versionId)
      : (vs.find((v) => v.id === doc.currentVersionId) ?? vs[0]);
    if (!version) throw new NotFoundError('Document not found');
    return version;
  }
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
