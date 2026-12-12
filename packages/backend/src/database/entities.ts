import { PasswordResetToken } from '../modules/auth/password-reset-token.entity.js';
import { RefreshToken } from '../modules/auth/refresh-token.entity.js';
import { User } from '../modules/auth/user.entity.js';
import { Conversation } from '../modules/chat/conversation.entity.js';
import { Message } from '../modules/chat/message.entity.js';
import { Chunk } from '../modules/documents/chunk.entity.js';
import { Document } from '../modules/documents/document.entity.js';
import { DocumentVersion } from '../modules/documents/document-version.entity.js';

/**
 * Explicit entity registry (no globs, so it works from both `tsx` and compiled `dist`).
 * Each phase appends its entities here.
 */
export const entities: Function[] = [
  User,
  RefreshToken,
  PasswordResetToken,
  Document,
  DocumentVersion,
  Chunk,
  Conversation,
  Message,
];
