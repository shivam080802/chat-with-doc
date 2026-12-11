import { pathToFileURL } from 'node:url';
import type { DataSource } from 'typeorm';
import { dataSource } from './data-source.js';
import { logger } from '../lib/logger.js';

export async function runMigrations(ds: DataSource): Promise<string[]> {
  const executed = await ds.runMigrations({ transaction: 'each' });
  return executed.map((m) => m.name);
}

export async function revertLastMigration(ds: DataSource): Promise<void> {
  await ds.undoLastMigration({ transaction: 'each' });
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== 'run' && command !== 'revert') {
    throw new Error('Usage: migrate.ts <run|revert>');
  }
  await dataSource.initialize();
  try {
    if (command === 'run') {
      const names = await runMigrations(dataSource);
      logger.info(
        { migrations: names },
        names.length ? 'migrations applied' : 'already up to date',
      );
    } else {
      await revertLastMigration(dataSource);
      logger.info('last migration reverted');
    }
  } finally {
    await dataSource.destroy();
  }
}

// Run only when executed directly, so tests can import the functions above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.fatal({ err }, 'migration failed');
    process.exit(1);
  });
}
