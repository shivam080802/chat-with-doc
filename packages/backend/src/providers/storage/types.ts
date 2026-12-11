import type { Readable } from 'node:stream';

export interface PutFileInput {
  /** `{userId}/{versionId}` style key. */
  key: string;
  body: Buffer | Readable;
  contentType: string;
  contentLength?: number;
}

export interface FileStorage {
  put(input: PutFileInput): Promise<void>;
  getStream(key: string): Promise<Readable>;
  /** Short-lived signed download URL. Objects are never public. */
  signedUrl(key: string, options: { expiresInSeconds: number; filename?: string }): Promise<string>;
  delete(key: string): Promise<void>;
}
