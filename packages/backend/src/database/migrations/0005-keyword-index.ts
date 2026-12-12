import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keyword search filters by `user_id` and `is_current` and matches `tsv`. The 0003 GIN index
 * covers `tsv` alone, across every tenant: a common word makes Postgres collect every user's
 * matching chunks before filtering. A partial composite GIN index (`btree_gin`, a trusted
 * contrib extension) narrows the scan to one user's current chunks inside the index, and
 * skips retired versions' rows entirely.
 */
export class KeywordIndex1765756800000 implements MigrationInterface {
  name = 'KeywordIndex1765756800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS btree_gin');
    await queryRunner.query(
      'CREATE INDEX ix_chunks_user_tsv_current ON chunks USING gin (user_id, tsv) WHERE is_current',
    );
    await queryRunner.query('DROP INDEX IF EXISTS ix_chunks_tsv');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE INDEX ix_chunks_tsv ON chunks USING gin (tsv)');
    await queryRunner.query('DROP INDEX IF EXISTS ix_chunks_user_tsv_current');
    await queryRunner.query('DROP EXTENSION IF EXISTS btree_gin');
  }
}
