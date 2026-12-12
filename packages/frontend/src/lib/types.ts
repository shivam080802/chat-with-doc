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

/** One block of a document's reading view. Plain text only: rendered as text, never HTML. */
export type PreviewBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; caption?: string; header: string[][]; rows: string[][] }
  | { kind: 'code'; text: string };

/** A sheet of a workbook, or the whole document (`name` null). */
export interface PreviewSection {
  name: string | null;
  blocks: PreviewBlock[];
}

export interface DocumentPreview {
  versionId: string;
  versionNo: number;
  filename: string;
  format: DocumentFormat;
  /** `file`: the original in the browser's own viewer (PDF). `blocks`: a reading view. */
  mode: 'file' | 'blocks';
  sections: PreviewSection[];
  /** The reading view was cut at the size limit; the original file has the rest. */
  truncated: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  /** Document ids the conversation is limited to, or null for all documents. */
  documentIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  /** The `[n]` marker used in the answer text. */
  n: number;
  documentId: string;
  versionId: string;
  chunkIds: string[];
  /** Null when the source no longer exists (document deleted). */
  documentTitle: string | null;
  versionNo: number | null;
  /** False when a newer version has replaced the cited one. */
  isCurrentVersion: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  sectionPath: string | null;
  available: boolean;
}

/**
 * `complete`: a grounded answer. `abstained`: not found in the documents.
 * `interrupted`: stopped or cut off mid-answer.
 */
export type MessageStatus = 'complete' | 'abstained' | 'interrupted';

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  /** True only for answers backed by at least one valid citation. */
  grounded: boolean;
  citations: Citation[];
  /** The answer hit the output length limit. */
  truncated: boolean;
  createdAt: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

export interface Passage {
  chunkId: string;
  kind: ChunkKind;
  text: string;
  pageStart: number | null;
  pageEnd: number | null;
}

export interface MessageSource extends Citation {
  passages: Passage[];
}

export type AnswerStage = 'rewriting' | 'searching' | 'generating';

/** Server-sent events of one answer. */
export type ChatEvent =
  | { type: 'start'; conversation: Conversation; userMessage: Message; assistantMessageId: string }
  | { type: 'status'; stage: AnswerStage }
  | { type: 'sources'; standaloneQuery: string | null; sources: Citation[] }
  | { type: 'delta'; text: string }
  | { type: 'done'; conversation: Conversation; message: Message }
  | { type: 'error'; code: string; message: string; retryable: boolean };

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
