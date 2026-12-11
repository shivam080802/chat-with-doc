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
 * Makes a finished version the document's current one, atomically: the previous version and
 * its chunks stop being current, this version and its chunks start being current, and the
 * document points at it. Search never sees a half-published document.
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
): Promise<void> {
  await manager.transaction(async (tx) => {
    const { versionId, documentId, userId } = input;
    await tx.query(
      'UPDATE chunks SET is_current = false WHERE document_id = $1 AND user_id = $2 AND is_current AND version_id <> $3',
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
      [
        versionId,
        userId,
        input.chunkCount,
        input.pageCount,
        JSON.stringify(input.warnings),
        input.parser,
      ],
    );
    await tx.query(
      'UPDATE documents SET current_version_id = $1, updated_at = now() WHERE id = $2 AND user_id = $3',
      [versionId, documentId, userId],
    );
  });
}
