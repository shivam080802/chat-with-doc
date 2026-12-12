import { randomUUID } from 'node:crypto';
import { IsNull, type DataSource, type EntityManager } from 'typeorm';
import { env } from '../../config/env.js';
import { AppError, ConflictError, UnauthorizedError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import { RefreshToken } from './refresh-token.entity.js';
import { randomToken, sha256, signAccessToken } from './tokens.js';
import { User } from './user.entity.js';

export interface AuthUser {
  id: string;
  email: string;
}

/** Everything a successful signup / login / refresh produces. The controller splits it. */
export interface Session {
  user: AuthUser;
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** Delivers the reset link. In production this enqueues an email job. */
export interface PasswordResetMailer {
  send(to: string, link: string): Promise<void>;
}

export interface AuthServiceDeps {
  dataSource: DataSource;
  mailer: PasswordResetMailer;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isUniqueViolation(err: unknown): boolean {
  const driverError = (err as { driverError?: { code?: string } } | null)?.driverError;
  return driverError?.code === '23505';
}

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 401, 'Incorrect email or password');

/**
 * Revokes every live refresh token of a family or a user. A single `UPDATE ... WHERE revoked_at
 * IS NULL` would miss the token a concurrent refresh is issuing: it waits on the old row's lock,
 * then re-checks only that row with a snapshot taken before the new token existed. Locking the
 * live rows first waits for that refresh to commit; the UPDATE then starts with a fresh
 * snapshot that includes its new token (READ COMMITTED).
 */
async function revokeLiveTokens(
  manager: EntityManager,
  column: 'family_id' | 'user_id',
  value: string,
): Promise<void> {
  await manager.query(
    `SELECT id FROM refresh_tokens WHERE ${column} = $1 AND revoked_at IS NULL ORDER BY id FOR UPDATE`,
    [value],
  );
  await manager.query(
    `UPDATE refresh_tokens SET revoked_at = now() WHERE ${column} = $1 AND revoked_at IS NULL`,
    [value],
  );
}

/** Business logic only: no Express types in here. */
export function createAuthService({ dataSource, mailer }: AuthServiceDeps) {
  const toUser = (user: User): AuthUser => ({ id: user.id, email: user.email });

  async function issueSession(
    manager: EntityManager,
    user: User,
    familyId: string = randomUUID(),
  ): Promise<Session> {
    const refreshToken = randomToken();
    const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS);
    await manager.insert(RefreshToken, {
      userId: user.id,
      familyId,
      tokenHash: sha256(refreshToken),
      expiresAt: refreshExpiresAt,
      revokedAt: null,
    });
    const access = await signAccessToken(user.id);
    return {
      user: toUser(user),
      accessToken: access.token,
      expiresIn: access.expiresIn,
      refreshToken,
      refreshExpiresAt,
    };
  }

  /** Issues a reset link if the email has an account. Runs after the response is sent. */
  async function sendResetLink(emailInput: string): Promise<void> {
    const user = await dataSource
      .getRepository(User)
      .findOne({ where: { email: normalizeEmail(emailInput) } });
    if (!user) return;

    const token = randomToken();
    await dataSource.transaction(async (manager) => {
      // Only the newest link works.
      await manager.update(
        PasswordResetToken,
        { userId: user.id, usedAt: IsNull() },
        { usedAt: new Date() },
      );
      await manager.insert(PasswordResetToken, {
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + env.PASSWORD_RESET_TTL_MINUTES * 60_000),
        usedAt: null,
      });
    });

    // The token sits in the URL fragment, so it never reaches server logs or Referer headers.
    const link = `${env.APP_URL.replace(/\/$/, '')}/reset-password#token=${token}`;
    try {
      await mailer.send(user.email, link);
    } catch (err) {
      // Failing here would reveal that the account exists, so log and carry on.
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'reset email not queued',
      );
    }
  }

  return {
    async signup(input: { email: string; password: string }): Promise<Session> {
      const passwordHash = await hashPassword(input.password);
      return dataSource.transaction(async (manager) => {
        let user: User;
        try {
          user = await manager.save(
            manager.create(User, { email: normalizeEmail(input.email), passwordHash }),
          );
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new ConflictError('An account with this email already exists');
          }
          throw err;
        }
        return issueSession(manager, user);
      });
    },

    async login(input: { email: string; password: string }): Promise<Session> {
      const user = await dataSource
        .getRepository(User)
        .findOne({ where: { email: normalizeEmail(input.email) } });
      if (!user) {
        await verifyDummyPassword(input.password);
        throw invalidCredentials();
      }
      if (!(await verifyPassword(user.passwordHash, input.password))) throw invalidCredentials();
      return dataSource.transaction((manager) => issueSession(manager, user));
    },

    /**
     * Rotates the refresh token. A revoked token presented again after the grace window means
     * it leaked: the whole family is revoked. The revoke has to commit, so reuse is reported
     * after the transaction instead of by throwing inside it.
     */
    async refresh(rawToken: string | undefined): Promise<Session> {
      if (!rawToken) throw new UnauthorizedError('Not signed in');

      const outcome = await dataSource.transaction(
        async (manager): Promise<{ session: Session } | { reused: true } | { invalid: true }> => {
          const current = await manager
            .createQueryBuilder(RefreshToken, 'token')
            .setLock('pessimistic_write')
            .where('token.tokenHash = :hash', { hash: sha256(rawToken) })
            .getOne();
          const now = new Date();
          if (!current || current.expiresAt <= now) return { invalid: true };

          if (current.revokedAt) {
            const withinGrace =
              now.getTime() - current.revokedAt.getTime() <= env.REFRESH_REUSE_GRACE_SECONDS * 1000;
            const familyActive =
              (await manager.count(RefreshToken, {
                where: { familyId: current.familyId, revokedAt: IsNull() },
              })) > 0;
            // Signed out (logout, reset, earlier reuse): nothing left to protect.
            if (!familyActive) return { invalid: true };
            // Just rotated (second tab, lost response): allow. Later, it means the token leaked.
            if (!withinGrace) {
              await revokeLiveTokens(manager, 'family_id', current.familyId);
              return { reused: true };
            }
          } else {
            await manager.update(RefreshToken, { id: current.id }, { revokedAt: now });
          }

          const user = await manager.findOne(User, { where: { id: current.userId } });
          if (!user) return { invalid: true };
          return { session: await issueSession(manager, user, current.familyId) };
        },
      );

      if ('session' in outcome) return outcome.session;
      if ('reused' in outcome) logger.warn('refresh token reuse detected; session family revoked');
      throw new UnauthorizedError('Session expired, please log in again');
    },

    /** Always succeeds from the caller's point of view, whether or not the token was known. */
    async logout(rawToken: string | undefined): Promise<void> {
      if (!rawToken) return;
      const token = await dataSource
        .getRepository(RefreshToken)
        .findOne({ where: { tokenHash: sha256(rawToken) } });
      if (!token) return;
      await dataSource.transaction((manager) =>
        revokeLiveTokens(manager, 'family_id', token.familyId),
      );
    },

    async me(userId: string): Promise<AuthUser> {
      const user = await dataSource.getRepository(User).findOne({ where: { id: userId } });
      if (!user) throw new UnauthorizedError();
      return toUser(user);
    },

    /**
     * Same result whether or not the email has an account (no account enumeration). The work
     * runs after the caller is answered, so response time does not reveal it either.
     */
    async forgotPassword(emailInput: string): Promise<void> {
      setImmediate(() => {
        sendResetLink(emailInput).catch((err: unknown) =>
          logger.error(
            { err: err instanceof Error ? err.message : String(err) },
            'password reset request failed',
          ),
        );
      });
    },

    async resetPassword(input: { token: string; password: string }): Promise<void> {
      const passwordHash = await hashPassword(input.password);
      const ok = await dataSource.transaction(async (manager) => {
        const row = await manager
          .createQueryBuilder(PasswordResetToken, 'token')
          .setLock('pessimistic_write')
          .where('token.tokenHash = :hash', { hash: sha256(input.token) })
          .getOne();
        const now = new Date();
        if (!row || row.usedAt || row.expiresAt <= now) return false;

        await manager.update(PasswordResetToken, { id: row.id }, { usedAt: now });
        await manager.update(User, { id: row.userId }, { passwordHash });
        // Everyone signed in with the old password is signed out.
        await revokeLiveTokens(manager, 'user_id', row.userId);
        return true;
      });
      if (!ok)
        throw new AppError('INVALID_RESET_TOKEN', 400, 'This reset link is invalid or has expired');
    },

    /** Removes expired token rows. Revoked-but-unexpired rows stay: they power reuse detection. */
    async cleanupExpiredTokens(): Promise<{ refreshTokens: number; resetTokens: number }> {
      const now = new Date();
      const [refresh, reset] = await Promise.all([
        dataSource
          .createQueryBuilder()
          .delete()
          .from(RefreshToken)
          .where('expires_at < :now', { now })
          .execute(),
        dataSource
          .createQueryBuilder()
          .delete()
          .from(PasswordResetToken)
          .where('expires_at < :now', { now })
          .execute(),
      ]);
      return { refreshTokens: refresh.affected ?? 0, resetTokens: reset.affected ?? 0 };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
