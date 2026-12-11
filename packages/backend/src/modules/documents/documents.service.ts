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
}

const PROCESSING: VersionStatus[] = ['uploaded', 'parsing', 'embedding'];
const UPLOADS_PER_HOUR = 60;
export const SIGNED_URL_SECONDS = 300;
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
    async beforeUpload(userId: string): Promise<void> {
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

      const docCount = await documents().countBy({ userId });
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
     * Records a stored upload as a new document (version 1) and queues its ingestion. The
     * same file uploaded again by the same user is a 409 pointing at the existing document.
     */
    async createFromUpload(
      userId: string,
      upload: StoredUpload,
      title?: string,
    ): Promise<DocumentDto> {
      const existing = await versions().findOne({
        where: { userId, sha256: upload.sha256 },
        order: { createdAt: 'ASC' },
      });
      if (existing) {
        await deps
          .storage()
          .delete(upload.storageKey)
          .catch(() => undefined);
        throw new AppError('DUPLICATE_DOCUMENT', 409, 'You have already uploaded this file.', {
          documentId: existing.documentId,
        });
      }

      const { doc, version } = await dataSource.transaction(async (tx) => {
        const doc = await tx.save(
          tx.create(Document, {
            userId,
            title: title?.trim() || titleFromFilename(upload.originalname),
          }),
        );
        const version = await tx.save(
          tx.create(DocumentVersion, {
            id: upload.versionId,
            documentId: doc.id,
            userId,
            versionNo: 1,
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

      try {
        await deps.enqueueIngestion(version.id);
      } catch (err) {
        // Without a queued job the document would wait forever: undo and report.
        await documents().delete({ id: doc.id, userId });
        await deps
          .storage()
          .delete(upload.storageKey)
          .catch(() => undefined);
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
        { documentId: doc.id, versionId: version.id, format: upload.format, size: upload.size },
        'document uploaded',
      );
      return toDto(doc, [version]);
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

    /** Short-lived signed URL for the original file (current version, else the newest). */
    async fileUrl(userId: string, documentId: string): Promise<string> {
      const doc = await ownDocument(userId, documentId);
      const vs = await versionsOf(userId, [doc.id]);
      const version = vs.find((v) => v.id === doc.currentVersionId) ?? vs[0];
      if (!version) throw new NotFoundError('Document not found');
      return deps.storage().signedUrl(version.storageKey, {
        expiresInSeconds: SIGNED_URL_SECONDS,
        filename: version.filename,
      });
    },
  };
}

export type DocumentsService = ReturnType<typeof createDocumentsService>;
