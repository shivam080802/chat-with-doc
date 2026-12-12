import type { EntityManager } from 'typeorm';
import type { IngestionWarning } from '../documents/document-version.entity.js';
import type { EmbeddedChunk } from './embed.js';

/**
 * Chunk writes use raw, parameterised SQL: pgvector values and bulk inserts are outside what
 * the ORM does well. Every statement carries the ids it is scoped to.
 */

const INSERT_BATCH = 100;
const COLUMNS = [
  'version_id',
  'document_id',
  'user_id',
  'ordinal',
  'kind',
  'section_path',
  'page_start',
  'page_end',
  'location',
  'text',
  'context_prefix',
  'token_count',
  'content_hash',
  'embedding',
  'embedding_model',
] as const;

/** pgvector text form: "[0.1,0.2,…]". */
const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;

/** Removes chunks left by an earlier, interrupted attempt at this version. */
export async function deleteVersionChunks(
  manager: EntityManager,
  versionId: string,
): Promise<void> {
  await manager.query('DELETE FROM chunks WHERE version_id = $1', [versionId]);
}

export async function insertChunks(
  manager: EntityManager,
  ids: { versionId: string; documentId: string; userId: string; embeddingModel: string },
  chunks: EmbeddedChunk[],
): Promise<void> {
  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    const batch = chunks.slice(i, i + INSERT_BATCH);
    const params: unknown[] = [];
    const rows = batch.map((c) => {
      const values = [
        ids.versionId,
        ids.documentId,
        ids.userId,
        c.ordinal,
        c.kind,
        c.sectionPath,
        c.pageStart,
        c.pageEnd,
        JSON.stringify(c.location),
        c.text,
        c.contextPrefix,
        c.tokenCount,
        c.contentHash,
        vectorLiteral(c.embedding),
        ids.embeddingModel,
      ];
      const placeholders = values.map((v, k) => {
        params.push(v);
        const n = params.length;
        return COLUMNS[k] === 'embedding'
          ? `$${n}::vector`
          : COLUMNS[k] === 'location'
            ? `$${n}::jsonb`
            : `$${n}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    await manager.query(
      `INSERT INTO chunks (${COLUMNS.join(', ')}) VALUES ${rows.join(', ')}`,
      params,
    );
  }
}

/**
 * Makes a processed version the one answers come from, in one transaction (PRD rule 3):
 * the previous current version is retired and this one becomes current, so search never sees
 * zero or two versions of a document. Retired versions keep their chunk text, so old answers
 * can still open their cited passages ("older version"), but lose their vectors, which keeps
 * the HNSW index to current content only. A version that finishes after a newer one has
 * already become current is stored as ready but never made current.
 */
export async function publishVersion(
  manager: EntityManager,
  input: {
    versionId: string;
    documentId: string;
    userId: string;
    chunkCount: number;
    pageCount: number | null;
    warnings: IngestionWarning[];
    parser: string;
  },
): Promise<'current' | 'superseded' | 'gone'> {
  return manager.transaction(async (tx) => {
    const { versionId, documentId, userId } = input;
    // Serialises publishes (and deletes) of one document.
    const docs = (await tx.query(
      'SELECT current_version_id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [documentId, userId],
    )) as { current_version_id: string | null }[];
    if (docs.length === 0) return 'gone';
    const rows = (await tx.query(
      `SELECT id, version_no FROM document_versions
        WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, [versionId, docs[0]!.current_version_id].filter(Boolean)],
    )) as { id: string; version_no: number }[];
    const mine = rows.find((r) => r.id === versionId);
    if (!mine) return 'gone';
    const current = rows.find((r) => r.id !== versionId);

    const readyFields = [
      versionId,
      userId,
      input.chunkCount,
      input.pageCount,
      JSON.stringify(input.warnings),
      input.parser,
    ];
    if (current && current.version_no > mine.version_no) {
      await tx.query('UPDATE chunks SET embedding = NULL WHERE version_id = $1 AND user_id = $2', [
        versionId,
        userId,
      ]);
      await tx.query(
        `UPDATE document_versions
            SET is_current = false, status = 'ready', chunk_count = $3, page_count = $4,
                warnings = $5::jsonb, parser = $6, error_code = NULL, error_message = NULL,
                updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        readyFields,
      );
      return 'superseded';
    }

    await tx.query(
      `UPDATE chunks SET is_current = false, embedding = NULL
        WHERE document_id = $1 AND user_id = $2 AND version_id <> $3
          AND (is_current OR embedding IS NOT NULL)`,
      [documentId, userId, versionId],
    );
    await tx.query(
      `UPDATE document_versions SET is_current = false, updated_at = now()
        WHERE document_id = $1 AND user_id = $2 AND is_current AND id <> $3`,
      [documentId, userId, versionId],
    );
    await tx.query('UPDATE chunks SET is_current = true WHERE version_id = $1 AND user_id = $2', [
      versionId,
      userId,
    ]);
    await tx.query(
      `UPDATE document_versions
          SET is_current = true, status = 'ready', chunk_count = $3, page_count = $4, warnings = $5::jsonb,
              parser = $6, error_code = NULL, error_message = NULL, updated_at = now()
        WHERE id = $1 AND user_id = $2`,
      readyFields,
    );
    await tx.query(
      'UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2 AND user_id = $3',
      [versionId, documentId, userId],
    );
    return 'current';
  });
}
