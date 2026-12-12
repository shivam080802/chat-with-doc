import { createHash, randomUUID } from 'node:crypto';
import { PassThrough, Transform, type TransformCallback } from 'node:stream';
import type { Request } from 'express';
import multer from 'multer';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { FileStorage } from '../../providers/storage/types.js';
import type { DocumentFormat } from './document-version.entity.js';
import { checkExtension, detectFormat, SNIFF_BYTES } from './file-type.js';

/** What the storage engine adds to multer's file object once the file is safely stored. */
export interface StoredUpload {
  originalname: string;
  versionId: string;
  storageKey: string;
  sha256: string;
  size: number;
  format: DocumentFormat;
  detectedMime: string;
}

export interface UploadStorageDeps {
  storage: () => FileStorage;
  maxBytes: number;
  /** Quotas and the per-user upload rate, checked before the first byte is stored. */
  /** Quotas and rate; `documentId` is set when uploading a new version of that document. */
  beforeUpload: (userId: string, documentId: string | null) => Promise<void>;
}

const unsupported = (message: string) => new AppError('UNSUPPORTED_FILE_TYPE', 415, message);
export const tooLarge = (maxBytes: number) =>
  new AppError(
    'FILE_TOO_LARGE',
    413,
    `Files can be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`,
  );

/**
 * Hashes and counts every byte, enforces the size cap, and holds back the first bytes until
 * the type check has passed, so nothing that fails the check is ever stored as a whole.
 */
class Inspector extends Transform {
  readonly hash = createHash('sha256');
  size = 0;
  detection: Awaited<ReturnType<typeof detectFormat>> | null = null;
  private held: Buffer[] = [];
  private heldBytes = 0;

  constructor(
    private readonly filename: string,
    private readonly maxBytes: number,
  ) {
    super();
  }

  private async release(): Promise<void> {
    const head = Buffer.concat(this.held, this.heldBytes);
    this.detection = await detectFormat(this.filename, head);
    if (!this.detection.ok) throw unsupported(this.detection.message);
    this.push(head);
    this.held = [];
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.size += chunk.length;
    if (this.size > this.maxBytes) return done(tooLarge(this.maxBytes));
    this.hash.update(chunk);
    if (this.detection) return done(null, chunk);
    this.held.push(chunk);
    this.heldBytes += chunk.length;
    if (this.heldBytes < SNIFF_BYTES) return done();
    this.release().then(() => done(), done);
  }

  override _flush(done: TransformCallback): void {
    if (this.size === 0) return done(new AppError('EMPTY_FILE', 400, 'The file is empty.'));
    if (this.detection) return done();
    this.release().then(() => done(), done);
  }
}

/**
 * Multer storage engine: streams the upload straight to object storage (no buffering in API
 * memory, no local disk), computing the sha256 and checking the type on the way. Runs after
 * authentication (tsoa order), so the user is known before anything is written.
 */
export function createUploadStorage(deps: UploadStorageDeps): multer.StorageEngine {
  return {
    _handleFile(req: Request, file, cb) {
      file.originalname = cleanFilename(file.originalname);
      void (async () => {
        const userId = req.auth?.userId;
        if (!userId) throw new AppError('UNAUTHORIZED', 401, 'Authentication required');
        const early = checkExtension(file.originalname);
        if (early && !early.ok) throw unsupported(early.message);
        // `POST /documents/{documentId}/versions` targets an existing document.
        const target = (req.params as { documentId?: string } | undefined)?.documentId;
        await deps.beforeUpload(userId, typeof target === 'string' ? target : null);

        const versionId = randomUUID();
        const storageKey = `${userId}/${versionId}`;
        const inspector = new Inspector(file.originalname, deps.maxBytes);
        const body = new PassThrough();
        // Multer signals its own size limit on the source stream.
        file.stream.on('limit', () => inspector.destroy(tooLarge(deps.maxBytes)));
        file.stream.on('error', (err) => inspector.destroy(err));
        inspector.on('error', (err) => body.destroy(err));
        file.stream.pipe(inspector).pipe(body);

        try {
          await deps
            .storage()
            .put({ key: storageKey, body, contentType: 'application/octet-stream' });
        } catch (err) {
          // A failed multipart upload is aborted by the SDK; a finished one is removed here.
          await deps
            .storage()
            .delete(storageKey)
            .catch(() => undefined);
          throw inspector.errored ?? err;
        }
        if (inspector.errored || !inspector.detection?.ok) {
          await deps
            .storage()
            .delete(storageKey)
            .catch(() => undefined);
          throw inspector.errored ?? unsupported('Unsupported file type.');
        }
        const stored: StoredUpload = {
          originalname: file.originalname,
          versionId,
          storageKey,
          sha256: inspector.hash.digest('hex'),
          size: inspector.size,
          format: inspector.detection.format,
          detectedMime: inspector.detection.mime,
        };
        return stored;
      })().then(
        (stored) => cb(null, stored as Partial<Express.Multer.File>),
        (err: unknown) => cb(err instanceof Error ? err : new Error('upload failed')),
      );
    },

    _removeFile(_req, file, cb) {
      const key = (file as Partial<StoredUpload>).storageKey;
      if (!key) return cb(null);
      deps
        .storage()
        .delete(key)
        .then(
          () => cb(null),
          (err: unknown) => {
            logger.warn(
              { err: err instanceof Error ? err.message : 'unknown' },
              'could not remove a rejected upload',
            );
            cb(null);
          },
        );
    },
  };
}

/**
 * The client's filename is untrusted: it becomes the title, the duplicate-name match and the
 * download name. Control characters (including CR/LF), path separators and bidi overrides are
 * removed, the text is NFC-normalised, and the length is capped.
 */
export function cleanFilename(raw: string): string {
  const cleaned = raw
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 255) return cleaned || 'file';
  // Keep the extension when shortening.
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : '';
  return cleaned.slice(0, 255 - ext.length) + ext;
}

/** The multer instance tsoa uses for uploads: one file, a few small fields, size capped. */
export function createUploadMulter(deps: UploadStorageDeps): multer.Multer {
  return multer({
    storage: createUploadStorage(deps),
    // Browsers send raw UTF-8 filenames; busboy's default (latin1) would garble "Résumé.pdf".
    defParamCharset: 'utf8',
    limits: { fileSize: deps.maxBytes, files: 1, fields: 5, fieldSize: 4 * 1024, parts: 7 },
  });
}
