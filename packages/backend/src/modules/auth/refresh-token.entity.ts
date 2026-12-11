import { Column, Entity } from 'typeorm';
import { AppBaseEntity } from '../../database/base.entity.js';

/**
 * One row per issued refresh token. Only the sha256 of the token is stored. Tokens rotate on
 * every refresh and stay in one `familyId`, so reuse of a revoked token can revoke the family.
 */
@Entity('refresh_tokens')
export class RefreshToken extends AppBaseEntity {
  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'uuid' })
  familyId!: string;

  @Column({ type: 'text', unique: true })
  tokenHash!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;
}
