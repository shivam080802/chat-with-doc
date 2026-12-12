import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Conversations and their messages. Messages store citation ids (chunk, document, version),
 * never quoted document text (PRD rule 6); citation details are resolved from the chunks at
 * read time, so a deleted document leaves no text behind in old answers' sources.
 * `summary` holds a rolling summary of the turns up to `summarized_until` that no longer fit
 * the history budget.
 */
export class Chat1765670400000 implements MigrationInterface {
  name = 'Chat1765670400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        title text NOT NULL,
        document_ids uuid[],
        summary text,
        summarized_until timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_conversations_user_updated ON conversations (user_id, updated_at DESC)',
    );

    await queryRunner.query(`
      CREATE TABLE messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('user', 'assistant')),
        content text NOT NULL,
        status text NOT NULL DEFAULT 'complete'
          CHECK (status IN ('complete', 'abstained', 'interrupted')),
        grounded boolean NOT NULL DEFAULT false,
        citations jsonb NOT NULL DEFAULT '[]',
        meta jsonb NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_messages_conversation ON messages (conversation_id, created_at, id)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS messages');
    await queryRunner.query('DROP TABLE IF EXISTS conversations');
  }
}
