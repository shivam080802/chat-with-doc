import type { MigrationInterface, QueryRunner } from 'typeorm';

/** pgvector for embeddings, citext for case-insensitive emails. */
export class Extensions1765411200000 implements MigrationInterface {
  name = 'Extensions1765411200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS vector');
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS citext');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP EXTENSION IF EXISTS citext');
    await queryRunner.query('DROP EXTENSION IF EXISTS vector');
  }
}
