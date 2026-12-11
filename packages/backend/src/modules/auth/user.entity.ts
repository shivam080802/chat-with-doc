import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

@Entity('users')
export class User extends AppBaseEntity {
  /** citext: unique and compared case-insensitively. The service also stores it lower-cased. */
  @Column({ type: 'citext', unique: true })
  email!: string;

  @Column({ type: 'text' })
  passwordHash!: string;
}
