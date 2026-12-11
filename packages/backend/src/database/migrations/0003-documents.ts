import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Documents, their versions and the searchable chunks. `user_id` is denormalised onto versions
 * and chunks so every query can filter by owner in the SQL itself (PRD rule 2), and
 * `is_current` on chunks lets search skip old versions without a join (PRD rule 3).
 */
export class Documents1765584000000 implements MigrationInterface {
  name = 'Documents1765584000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        title text NOT NULL,
        current_version_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_documents_user_updated ON documents (user_id, updated_at DESC)',
    );

    await queryRunner.query(`
      CREATE TABLE document_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        version_no integer NOT NULL,
        filename text NOT NULL,
        mime text NOT NULL,
        format text NOT NULL CHECK (format IN ('pdf', 'docx', 'md', 'txt', 'csv', 'xlsx')),
        size_bytes bigint NOT NULL,
        storage_key text NOT NULL,
        sha256 text NOT NULL,
        status text NOT NULL DEFAULT 'uploaded'
          CHECK (status IN ('uploaded', 'parsing', 'embedding', 'ready', 'failed')),
        error_code text,
        error_message text,
        page_count integer,
        chunk_count integer,
        warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
        parser text,
        is_current boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_document_versions_no UNIQUE (document_id, version_no)
      )`);
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_document_versions_current ON document_versions (document_id) WHERE is_current',
    );
    await queryRunner.query(
      'CREATE INDEX ix_document_versions_user_sha ON document_versions (user_id, sha256)',
    );
    await queryRunner.query(
      'CREATE INDEX ix_document_versions_user_status ON document_versions (user_id, status)',
    );
    await queryRunner.query(`
      ALTER TABLE documents ADD CONSTRAINT fk_documents_current_version
        FOREIGN KEY (current_version_id) REFERENCES document_versions (id)
        ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED`);

    await queryRunner.query(`
      CREATE TABLE chunks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        version_id uuid NOT NULL REFERENCES document_versions (id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        is_current boolean NOT NULL DEFAULT false,
        ordinal integer NOT NULL,
        kind text NOT NULL CHECK (kind IN ('prose', 'table', 'list', 'code')),
        section_path text NOT NULL DEFAULT '',
        page_start integer,
        page_end integer,
        location jsonb NOT NULL DEFAULT '{}'::jsonb,
        text text NOT NULL,
        context_prefix text NOT NULL,
        token_count integer NOT NULL,
        content_hash text NOT NULL,
        embedding vector(768),
        embedding_model text,
        tsv tsvector GENERATED ALWAYS AS (
          to_tsvector('english', context_prefix || ' ' || text)
        ) STORED,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops)',
    );
    await queryRunner.query('CREATE INDEX ix_chunks_tsv ON chunks USING gin (tsv)');
    await queryRunner.query('CREATE INDEX ix_chunks_user_current ON chunks (user_id, is_current)');
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_chunks_version_ordinal ON chunks (version_id, ordinal)',
    );
    await queryRunner.query('CREATE INDEX ix_chunks_user_hash ON chunks (user_id, content_hash)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS chunks');
    await queryRunner.query(
      'ALTER TABLE documents DROP CONSTRAINT IF EXISTS fk_documents_current_version',
    );
    await queryRunner.query('DROP TABLE IF EXISTS document_versions');
    await queryRunner.query('DROP TABLE IF EXISTS documents');
  }
}
