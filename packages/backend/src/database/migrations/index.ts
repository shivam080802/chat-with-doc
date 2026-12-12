import { Extensions1765411200000 } from './0001-extensions.js';
import { Auth1765497600000 } from './0002-auth.js';
import { Documents1765584000000 } from './0003-documents.js';
import { Chat1765670400000 } from './0004-chat.js';
import { KeywordIndex1765756800000 } from './0005-keyword-index.js';

/** Explicit, ordered migration list. Append new migrations here. */
export const migrations = [
  Extensions1765411200000,
  Auth1765497600000,
  Documents1765584000000,
  Chat1765670400000,
  KeywordIndex1765756800000,
];
