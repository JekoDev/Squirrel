import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import {
  loadPostgresMigrations,
  runPostgresMigrations,
} from '@squirrel/db';

import { connectionPoolAdapter } from './postgres-pool.ts';

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown PostgreSQL migration error.';
  return error.message
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted connection string]')
    .replace(/password\s*[:=]\s*[^\s,;]+/gi, 'password=[redacted]')
    .slice(0, 400);
}

export async function migratePostgresDatabase(
  connectionString = process.env.SQUIRREL_MIGRATOR_DATABASE_URL,
): Promise<void> {
  if (!connectionString?.trim()) {
    throw new Error('SQUIRREL_MIGRATOR_DATABASE_URL is required; use credentials for the separate migration-owner role.');
  }
  const normalizedConnectionString = connectionString.trim();

  const pool = new Pool({
    connectionString: normalizedConnectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    application_name: 'squirrel-postgres-migrator',
  });
  let migrationFailed = false;
  try {
    const migrations = await loadPostgresMigrations();
    const result = await runPostgresMigrations(connectionPoolAdapter(pool), migrations);
    console.info(JSON.stringify({ database: 'postgres', ...result }));
  } catch (error) {
    migrationFailed = true;
    throw error;
  } finally {
    try {
      await pool.end();
    } catch (error) {
      if (!migrationFailed) throw error;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await migratePostgresDatabase();
  } catch (error) {
    console.error(`PostgreSQL migration failed: ${safeErrorMessage(error)}`);
    process.exitCode = 1;
  }
}
