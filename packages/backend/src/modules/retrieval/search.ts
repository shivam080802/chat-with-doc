import type { DataSource, QueryRunner } from 'typeorm';
import type { ChunkKind, ChunkLocation } from '../documents/chunk.entity.js';
import type { Candidate } from './types.js';

/**
 * The SQL of the query path. Every statement is scoped by `user_id` and `is_current` in the
 * SQL itself (PRD rules 2 and 3), and optionally by a list of document ids. Each search runs
 * in its own short read-only transaction with a statement timeout, so the two searches can
 * run in parallel on separate pool connections.
 */

export interface SearchScope {
  userId: string;
  /** Restrict to these documents (already validated as UUIDs); null means all. */
  documentIds: string[] | null;
}

const STATEMENT_TIMEOUT_MS = 5_000;

const COLUMNS = `
  c.id, c.document_id, c.version_id, v.version_no, d.title AS document_title, c.ordinal, c.kind,
  c.section_path, c.page_start, c.page_end, c.location, c.text, c.context_prefix, c.token_count,
  c.content_hash`;

const JOINS = `
  JOIN document_versions v ON v.id = c.version_id
  JOIN documents d ON d.id = c.document_id`;

interface Row {
  id: string;
  document_id: string;
  version_id: string;
  version_no: number;
  document_title: string;
  ordinal: number;
  kind: ChunkKind;
  section_path: string;
  page_start: number | null;
  page_end: number | null;
  location: ChunkLocation;
  text: string;
  context_prefix: string;
  token_count: number;
  content_hash: string;
}

const toCandidate = (r: Row): Candidate => ({
  id: r.id,
  documentId: r.document_id,
  versionId: r.version_id,
  versionNo: r.version_no,
  documentTitle: r.document_title,
  ordinal: r.ordinal,
  kind: r.kind,
  sectionPath: r.section_path,
  pageStart: r.page_start,
  pageEnd: r.page_end,
  location: r.location,
  text: r.text,
  contextPrefix: r.context_prefix,
  tokenCount: r.token_count,
  contentHash: r.content_hash,
});

const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;

/**
 * Runs `fn` in a read-only transaction with `SET LOCAL` settings. BEGIN and the settings go
 * in one round trip (three in total with the query and COMMIT), which matters when the
 * database is across a network. Replica-ready: reads use the `slave` pool when configured.
 */
async function readOnly<T>(
  dataSource: DataSource,
  settings: Record<string, string | number>,
  fn: (runner: QueryRunner) => Promise<T>,
): Promise<T> {
  const runner = dataSource.createQueryRunner('slave');
  await runner.connect();
  // Values come from configuration (numbers and fixed words), never from the request.
  const sets = Object.entries({ statement_timeout: STATEMENT_TIMEOUT_MS, ...settings })
    .map(
      ([key, value]) => `SET LOCAL ${key} = ${typeof value === 'number' ? value : `'${value}'`};`,
    )
    .join(' ');
  let open = false;
  try {
    await runner.query(`BEGIN READ ONLY; ${sets}`);
    open = true;
    const result = await fn(runner);
    await runner.query('COMMIT');
    open = false;
    return result;
  } catch (err) {
    if (open) await runner.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await runner.release();
  }
}

/**
 * Keyword search: Postgres full-text search over `tsv` (prefix + text, english stemming).
 * Query terms are OR-ed so a natural-language question still matches chunks that contain
 * only some of its words; `ts_rank` (length-normalised) orders chunks with more and rarer
 * matches first. Uses the GIN index on `tsv` together with the `(user_id, is_current)` index.
 */
export async function keywordSearch(
  dataSource: DataSource,
  scope: SearchScope,
  query: string,
  limit: number,
): Promise<{ candidate: Candidate; rank: number }[]> {
  return readOnly(dataSource, {}, async (runner) => {
    const rows = (await runner.query(
      `WITH q AS (
         SELECT NULLIF(replace(plainto_tsquery('english', $2)::text, '&', '|'), '')::tsquery AS query
       )
       SELECT ${COLUMNS}, ts_rank(c.tsv, q.query, 1) AS rank
         FROM q, chunks c ${JOINS}
        WHERE q.query IS NOT NULL
          AND c.user_id = $1 AND c.is_current
          AND ($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))
          AND c.tsv @@ q.query
        ORDER BY rank DESC, c.id
        LIMIT $4`,
      [scope.userId, query, scope.documentIds, limit],
    )) as (Row & { rank: number })[];
    return rows.map((r) => ({ candidate: toCandidate(r), rank: Number(r.rank) }));
  });
}

/**
 * Vector search: cosine distance on the HNSW index. Iterative index scans keep returning
 * neighbours until enough rows pass the user / current / document filters, so filtering
 * does not starve the top-k; `relaxed_order` results are re-sorted by exact distance.
 */
export async function vectorSearch(
  dataSource: DataSource,
  scope: SearchScope,
  embedding: number[],
  limit: number,
  efSearch: number,
): Promise<{ candidate: Candidate; similarity: number }[]> {
  const settings = {
    'hnsw.ef_search': Math.max(efSearch, limit),
    'hnsw.iterative_scan': 'relaxed_order',
  };
  return readOnly(dataSource, settings, async (runner) => {
    const rows = (await runner.query(
      `WITH nearest AS MATERIALIZED (
         SELECT c.id, c.embedding <=> $2::vector AS distance
           FROM chunks c
          WHERE c.user_id = $1 AND c.is_current
            AND ($3::uuid[] IS NULL OR c.document_id = ANY($3::uuid[]))
          ORDER BY c.embedding <=> $2::vector
          LIMIT $4
       )
       SELECT ${COLUMNS}, 1 - n.distance AS similarity
         FROM nearest n
         JOIN chunks c ON c.id = n.id ${JOINS}
        WHERE c.user_id = $1
        ORDER BY n.distance, c.id`,
      [scope.userId, vectorLiteral(embedding), scope.documentIds, limit],
    )) as (Row & { similarity: number })[];
    return rows.map((r) => ({ candidate: toCandidate(r), similarity: Number(r.similarity) }));
  });
}

/** Exact cosine similarity for chunks found only by keyword search (primary-key lookups). */
export async function similarityFor(
  dataSource: DataSource,
  userId: string,
  chunkIds: string[],
  embedding: number[],
): Promise<Map<string, number>> {
  if (chunkIds.length === 0) return new Map();
  return readOnly(dataSource, {}, async (runner) => {
    const rows = (await runner.query(
      `SELECT id, 1 - (embedding <=> $3::vector) AS similarity
         FROM chunks WHERE user_id = $1 AND id = ANY($2::uuid[]) AND embedding IS NOT NULL`,
      [userId, chunkIds, vectorLiteral(embedding)],
    )) as { id: string; similarity: number }[];
    return new Map(rows.map((r) => [r.id, Number(r.similarity)]));
  });
}

/** Where each current chunk of one document sits, without its text (cheap for long documents). */
export interface ChunkOutline {
  id: string;
  ordinal: number;
  sectionPath: string;
  tokenCount: number;
}

/** The current version's chunks of one of the user's documents, in reading order. */
export async function documentOutline(
  dataSource: DataSource,
  userId: string,
  documentId: string,
): Promise<ChunkOutline[]> {
  return readOnly(dataSource, {}, async (runner) => {
    const rows = (await runner.query(
      `SELECT c.id, c.ordinal, c.section_path, c.token_count
         FROM chunks c
        WHERE c.user_id = $1 AND c.is_current AND c.document_id = $2
        ORDER BY c.ordinal`,
      [userId, documentId],
    )) as { id: string; ordinal: number; section_path: string; token_count: number }[];
    return rows.map((r) => ({
      id: r.id,
      ordinal: r.ordinal,
      sectionPath: r.section_path,
      tokenCount: r.token_count,
    }));
  });
}

/** Full current chunks by id, in reading order (document order as given, then ordinal). */
export async function currentChunksById(
  dataSource: DataSource,
  userId: string,
  documentIds: string[],
  chunkIds: string[],
): Promise<Candidate[]> {
  if (chunkIds.length === 0) return [];
  return readOnly(dataSource, {}, async (runner) => {
    const rows = (await runner.query(
      `SELECT ${COLUMNS}
         FROM chunks c ${JOINS}
        WHERE c.user_id = $1 AND c.is_current AND c.id = ANY($2::uuid[])
        ORDER BY array_position($3::uuid[], c.document_id), c.ordinal`,
      [userId, chunkIds, documentIds],
    )) as Row[];
    return rows.map(toCandidate);
  });
}
