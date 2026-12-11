import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

/** Single-use, short-lived. Only the sha256 of the emailed token is stored. */
@Entity('password_reset_tokens')
export class PasswordResetToken extends AppBaseEntity {
  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'text', unique: true })
  tokenHash!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  usedAt!: Date | null;
}
