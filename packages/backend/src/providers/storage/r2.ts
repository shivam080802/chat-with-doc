import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import type { FileStorage, PutFileInput } from './types.js';

export interface R2Config {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

/**
 * Cloudflare R2 through the S3 API. Works with any S3-compatible store. The bucket is private:
 * downloads only happen through short-lived signed URLs handed out after an ownership check.
 */
export class R2FileStorage implements FileStorage {
  private readonly client: S3Client;

  constructor(private readonly config: R2Config) {
    this.client = new S3Client({
      region: 'auto',
      endpoint: config.endpoint,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // R2 does not support the newer default checksum headers on every operation.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /** Multipart upload, so a stream is sent in parts and never buffered whole. */
  async put(input: PutFileInput): Promise<void> {
    await new Upload({
      client: this.client,
      params: {
        Bucket: this.config.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
      },
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
    }).done();
  }

  async getStream(key: string): Promise<Readable> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      if (!(result.Body instanceof Readable)) throw new Error('Unexpected object body');
      return result.Body;
    } catch (err) {
      if (err instanceof NoSuchKey) throw new Error(`Stored file not found: ${key}`);
      throw err;
    }
  }

  signedUrl(
    key: string,
    options: { expiresInSeconds: number; filename?: string },
  ): Promise<string> {
    const disposition = options.filename ? contentDisposition(options.filename) : undefined;
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ResponseContentDisposition: disposition,
      }),
      { expiresIn: options.expiresInSeconds },
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }
}

/**
 * RFC 6266 attachment header: an ASCII `filename` fallback plus the exact name in RFC 5987
 * `filename*` (which does not allow `'()*` unescaped, unlike `encodeURIComponent`).
 */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
