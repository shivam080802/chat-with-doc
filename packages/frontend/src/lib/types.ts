/** Shapes returned by the API. Mirrors docs/architecture.md (data model). */

export interface User {
  id: string;
  email: string;
}

/** Returned by signup, login and refresh. The refresh token is an httpOnly cookie, never in JS. */
export interface AuthSession {
  user: User;
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

export type DocumentStatus = 'uploaded' | 'parsing' | 'embedding' | 'ready' | 'failed';

export interface DocumentVersion {
  id: string;
  versionNo: number;
  filename: string;
  sizeBytes: number;
  status: DocumentStatus;
  /** User-safe failure reason when status is `failed`. */
  errorMessage: string | null;
  pageCount: number | null;
  isCurrent: boolean;
  createdAt: string;
}

export interface DocumentSummary {
  id: string;
  title: string;
  /** The version answers are drawn from; null until the first version is ready. */
  currentVersion: DocumentVersion | null;
  /** The newest upload, which may still be processing or have failed. */
  latestVersion: DocumentVersion;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  /** Document ids the conversation is limited to, or null for all documents. */
  documentScope: string[] | null;
  updatedAt: string;
}

export interface Citation {
  /** The `[n]` marker used in the answer text. */
  n: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionNo: number;
  page: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  /** False when the assistant abstained ("not found in your documents"). */
  grounded: boolean;
  createdAt: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
