import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

export type DocumentFormat = 'pdf' | 'docx' | 'md' | 'txt' | 'csv' | 'xlsx';
export type VersionStatus = 'uploaded' | 'parsing' | 'embedding' | 'ready' | 'failed';

/** A user-facing note about something the parser skipped or could not read. */
export interface IngestionWarning {
  code: string;
  message: string;
}

@Entity('document_versions')
export class DocumentVersion extends AppBaseEntity {
  @Column({ type: 'uuid' })
  documentId!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'integer' })
  versionNo!: number;

  @Column({ type: 'text' })
  filename!: string;

  @Column({ type: 'text' })
  mime!: string;

  @Column({ type: 'text' })
  format!: DocumentFormat;

  /** bigint arrives as a string from pg; converted at the edges. */
  @Column({ type: 'bigint' })
  sizeBytes!: string;

  @Column({ type: 'text' })
  storageKey!: string;

  @Column({ type: 'text' })
  sha256!: string;

  @Column({ type: 'text', default: 'uploaded' })
  status!: VersionStatus;

  @Column({ type: 'text', nullable: true })
  errorCode!: string | null;

  /** Safe to show to the user; never contains document text or internals. */
  @Column({ type: 'text', nullable: true })
  errorMessage!: string | null;

  @Column({ type: 'integer', nullable: true })
  pageCount!: number | null;

  @Column({ type: 'integer', nullable: true })
  chunkCount!: number | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  warnings!: IngestionWarning[];

  @Column({ type: 'text', nullable: true })
  parser!: string | null;

  @Column({ type: 'boolean', default: false })
  isCurrent!: boolean;
}
