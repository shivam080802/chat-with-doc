import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

@Entity('conversations')
export class Conversation extends AppBaseEntity {
  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  title!: string;

  /** Documents the conversation searches; null means all of the user's documents. */
  @Column({ type: 'uuid', array: true, nullable: true })
  documentIds!: string[] | null;

  /** Rolling summary of the turns that no longer fit the history budget. */
  @Column({ type: 'text', nullable: true })
  summary!: string | null;

  /** The summary covers messages created up to this time. */
  @Column({ type: 'timestamptz', nullable: true })
  summarizedUntil!: Date | null;
}
