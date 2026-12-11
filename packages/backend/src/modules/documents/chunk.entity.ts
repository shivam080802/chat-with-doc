import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

export type ChunkKind = 'prose' | 'table' | 'list' | 'code';

/** Where in the source a chunk came from, beyond pages (sheet and row range, source line). */
export interface ChunkLocation {
  sheet?: string;
  rowStart?: number;
  rowEnd?: number;
  line?: number;
}

/**
 * Read model for chunks. `embedding` (pgvector) and `tsv` (generated) are not mapped: chunks
 * are written and searched with raw SQL (see `modules/ingestion/chunk-store.ts`).
 */
@Entity('chunks')
export class Chunk extends AppBaseEntity {
  @Column({ type: 'uuid' })
  versionId!: string;

  @Column({ type: 'uuid' })
  documentId!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'boolean', default: false })
  isCurrent!: boolean;

  @Column({ type: 'integer' })
  ordinal!: number;

  @Column({ type: 'text' })
  kind!: ChunkKind;

  @Column({ type: 'text', default: '' })
  sectionPath!: string;

  @Column({ type: 'integer', nullable: true })
  pageStart!: number | null;

  @Column({ type: 'integer', nullable: true })
  pageEnd!: number | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  location!: ChunkLocation;

  @Column({ type: 'text' })
  text!: string;

  @Column({ type: 'text' })
  contextPrefix!: string;

  @Column({ type: 'integer' })
  tokenCount!: number;

  @Column({ type: 'text' })
  contentHash!: string;

  @Column({ type: 'text', nullable: true })
  embeddingModel!: string | null;
}
