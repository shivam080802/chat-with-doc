import { PasswordResetToken } from '../modules/auth/password-reset-token.entity.js';
import { RefreshToken } from '../modules/auth/refresh-token.entity.js';
import { User } from '../modules/auth/user.entity.js';

/**
 * Explicit entity registry (no globs, so it works from both `tsx` and compiled `dist`).
 * Each phase appends its entities here.
 */
export const entities: Function[] = [User, RefreshToken, PasswordResetToken];
