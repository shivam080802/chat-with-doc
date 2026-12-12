import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

export type MessageRole = 'user' | 'assistant';
/**
 * `complete`: a grounded answer. `abstained`: the documents did not support an answer (no
 * LLM call, or the model's answer had no valid citation). `interrupted`: stopped by the user
 * or cut off mid-stream; shown, but left out of the conversation memory.
 */
export type MessageStatus = 'complete' | 'abstained' | 'interrupted';

/** What an answer cites: ids only, never quoted text (PRD rule 6). */
export interface StoredCitation {
  /** The `[n]` marker in the answer. */
  n: number;
  documentId: string;
  versionId: string;
  chunkIds: string[];
}

/** Operational facts about how an answer was produced (no document text, no prompt). */
export interface MessageMeta {
  model?: string;
  promptVersion?: string;
  standaloneQuery?: string;
  usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number };
  finishReason?: string;
  truncated?: boolean;
  errorCode?: string;
  retrieval?: {
    /** `reading-order`: a whole-document question answered from the documents in order. */
    mode?: 'search' | 'reading-order';
    sufficient: boolean;
    bestSimilarity: number | null;
    blocks: number;
    degraded: boolean;
    /** Chunk ids of each context block, in prompt order ([n-1] is source [n]). */
    chunkIds?: string[][];
  };
  timingsMs?: Record<string, number>;
}

@Entity('messages')
export class Message extends AppBaseEntity {
  @Column({ type: 'uuid' })
  conversationId!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  role!: MessageRole;

  @Column({ type: 'text' })
  content!: string;

  @Column({ type: 'text', default: 'complete' })
  status!: MessageStatus;

  @Column({ type: 'boolean', default: false })
  grounded!: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  citations!: StoredCitation[];

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  meta!: MessageMeta;
}
