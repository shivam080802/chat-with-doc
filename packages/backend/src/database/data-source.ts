import 'reflect-metadata';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { env } from '../config/env.js';
import { entities } from './entities.js';
import { migrations } from './migrations/index.js';
import { SnakeNamingStrategy } from './snake-naming.strategy.js';

/**
 * Schema changes are migrations only: `synchronize` is never enabled. Runtime connections get
 * a bounded pool, a connect timeout and a statement timeout; migrations pass
 * `statementTimeoutMs: 0` because index builds can legitimately run long.
 */
export function buildDataSourceOptions(
  url: string,
  options: { statementTimeoutMs?: number; applicationName?: string } = {},
): DataSourceOptions {
  const statementTimeout = options.statementTimeoutMs ?? env.DB_STATEMENT_TIMEOUT_MS;
  return {
    type: 'postgres',
    url,
    entities,
    migrations,
    migrationsTableName: 'migrations',
    namingStrategy: new SnakeNamingStrategy(),
    // gen_random_uuid() is built into PostgreSQL 13+, no extension needed.
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    synchronize: false,
    logging: false,
    extra: {
      max: env.DB_POOL_SIZE,
      connectionTimeoutMillis: env.DB_CONNECT_TIMEOUT_MS,
      idleTimeoutMillis: 30_000,
      application_name: options.applicationName ?? 'rag',
      ...(statementTimeout > 0 ? { statement_timeout: statementTimeout } : {}),
    },
  };
}

export const dataSource = new DataSource(buildDataSourceOptions(env.DATABASE_URL));
