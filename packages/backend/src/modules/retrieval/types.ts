import type { ChunkKind, ChunkLocation } from '../documents/chunk.entity.js';

/** A chunk found by either search method, with its document metadata. */
export interface Candidate {
  id: string;
  documentId: string;
  versionId: string;
  versionNo: number;
  documentTitle: string;
  ordinal: number;
  kind: ChunkKind;
  sectionPath: string;
  pageStart: number | null;
  pageEnd: number | null;
  location: ChunkLocation;
  text: string;
  contextPrefix: string;
  tokenCount: number;
  contentHash: string;
}

/** Per-candidate evidence collected along the pipeline (all optional until known). */
export interface Signals {
  /** Cosine similarity to the query (0..1 for normalised vectors). */
  similarity: number | null;
  /** Postgres keyword rank (`ts_rank`, length-normalised), null when not a keyword hit. */
  keywordRank: number | null;
  vectorRankPos: number | null;
  keywordRankPos: number | null;
  /** First-stage RRF score (vector list + keyword list). */
  fused: number;
  /** Share of query terms found in the chunk. */
  coverage: number;
  /** Share of exact tokens (numbers, codes, quoted phrases) found verbatim. */
  exact: number;
  /** Share of query terms found in the section path or document title. */
  section: number;
  /** Rerank RRF score over all signals, scaled to 0..1 (1 = first on every signal). */
  score: number;
}

export interface Scored extends Candidate {
  signals: Signals;
}
