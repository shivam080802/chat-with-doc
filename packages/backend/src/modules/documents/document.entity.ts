import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

@Entity('documents')
export class Document extends AppBaseEntity {
  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  title!: string;

  /** The version answers come from; null until the first version is ready. */
  @Column({ type: 'uuid', nullable: true })
  currentVersionId!: string | null;
}
