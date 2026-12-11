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
export type DocumentFormat = 'pdf' | 'docx' | 'md' | 'txt' | 'csv' | 'xlsx';

/** Something the parser skipped or could not read, e.g. scanned pages. */
export interface IngestionWarning {
  code: string;
  message: string;
}

export interface DocumentVersion {
  id: string;
  versionNo: number;
  filename: string;
  format: DocumentFormat;
  sizeBytes: number;
  status: DocumentStatus;
  /** User-safe failure reason when status is `failed`. */
  error: { code: string; message: string } | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: IngestionWarning[];
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentSummary {
  id: string;
  title: string;
  /** The version answers are drawn from; null until the first version is ready. */
  currentVersion: DocumentVersion | null;
  /** The newest upload, which may still be processing or have failed. */
  latestVersion: DocumentVersion;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetail extends DocumentSummary {
  /** Newest first. */
  versions: DocumentVersion[];
}

export type ChunkKind = 'prose' | 'table' | 'list' | 'code';

/** One searchable piece of a document, as the parser and chunker read it. */
export interface Chunk {
  id: string;
  ordinal: number;
  kind: ChunkKind;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  location: { sheet?: string; rowStart?: number; rowEnd?: number; line?: number };
  text: string;
  tokenCount: number;
}

export interface ChunkPage {
  total: number;
  offset: number;
  limit: number;
  items: Chunk[];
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
