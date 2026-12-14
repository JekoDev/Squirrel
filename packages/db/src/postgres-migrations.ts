import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PostgresConnectionPool, PostgresQueryClient } from './postgres-tenant-transaction.ts';

export type PostgresMigration = { id: string; sql: string };
export type PostgresMigrationRun = { applied: string[]; currentVersion: string | null };

type StoredMigration = { migration_id: string; checksum: string };

const MIGRATION_ID = /^[0-9]{4}_[a-z0-9][a-z0-9-]{0,79}$/;
const MIGRATION_LEDGER = 'public.squirrel_schema_migrations';
const ADVISORY_LOCK_KEYS = [1_397_830_985, 1_380_273_228] as const;
const DEFAULT_MIGRATION_DIRECTORY = fileURLToPath(new URL('../migrations/postgres/', import.meta.url));

function normalizedSql(sql: string): string {
  return `${sql.replace(/\r\n?/g, '\n').trim()}\n`;
}

function migrationChecksum(sql: string): string {
  return createHash('sha256').update(normalizedSql(sql), 'utf8').digest('hex');
}

function compareMigrationIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function rowsFromResult<Row>(result: unknown): Row[] {
  if (!result || typeof result !== 'object' || !Array.isArray((result as { rows?: unknown }).rows)) {
    throw new TypeError('The PostgreSQL client returned an invalid query result.');
  }
  return (result as { rows: Row[] }).rows;
}

export function normalizeMigrations(migrations: readonly PostgresMigration[]): Array<PostgresMigration & { checksum: string }> {
  const seen = new Set<string>();
  const normalized = migrations.map((migration) => {
    if (!MIGRATION_ID.test(migration.id)) throw new TypeError(`Invalid PostgreSQL migration id: ${migration.id}`);
    if (seen.has(migration.id)) throw new TypeError(`Duplicate PostgreSQL migration id: ${migration.id}`);
    seen.add(migration.id);
    const sql = normalizedSql(migration.sql);
    if (!sql.trim()) throw new TypeError(`PostgreSQL migration ${migration.id} has no SQL.`);
    return { id: migration.id, sql, checksum: migrationChecksum(sql) };
  });
  return normalized.sort((left, right) => compareMigrationIds(left.id, right.id));
}

/** Load the checked-in, numbered PostgreSQL SQL files from the package migration directory. */
export async function loadPostgresMigrations(directory = DEFAULT_MIGRATION_DIRECTORY): Promise<PostgresMigration[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const sqlEntries = entries.filter((entry) => entry.name.endsWith('.sql') || entry.isSymbolicLink());
  if (sqlEntries.some((entry) => !entry.isFile() || !entry.name.endsWith('.sql'))) {
    throw new Error('POSTGRES_MIGRATION_DIRECTORY_INVALID: migration entries must be regular .sql files.');
  }
  const files = sqlEntries.sort((left, right) => compareMigrationIds(left.name, right.name));
  if (files.length === 0) throw new Error('POSTGRES_MIGRATIONS_MISSING: no PostgreSQL migration files were found.');
  return Promise.all(files.map(async (file) => ({
    id: file.name.slice(0, -4),
    sql: await readFile(join(directory, file.name), 'utf8'),
  })));
}

function assertAppliedHistory(
  migrations: readonly (PostgresMigration & { checksum: string })[],
  applied: readonly StoredMigration[],
): void {
  if (applied.length > migrations.length) {
    throw new Error('POSTGRES_MIGRATION_HISTORY_AHEAD: the database contains migrations missing from this release.');
  }
  for (const [index, row] of applied.entries()) {
    const expected = migrations[index];
    if (!expected || expected.id !== row.migration_id) {
      throw new Error(`POSTGRES_MIGRATION_HISTORY_GAP: unexpected applied migration ${row.migration_id}.`);
    }
    if (expected.checksum !== row.checksum) {
      throw new Error(`POSTGRES_MIGRATION_CHECKSUM_MISMATCH: applied migration ${row.migration_id} has changed.`);
    }
  }
}

async function rollback(client: PostgresQueryClient): Promise<Error | undefined> {
  try {
    await client.query('ROLLBACK');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error('PostgreSQL rollback failed.');
  }
}

/**
 * Apply ordered, forward-only PostgreSQL migrations under one transaction and
 * advisory lock. Use a migration-owner pool, never the application's runtime pool.
 */
export async function runPostgresMigrations(
  pool: PostgresConnectionPool,
  sourceMigrations: readonly PostgresMigration[],
  options: { lockTimeoutMs?: number } = {},
): Promise<PostgresMigrationRun> {
  const lockTimeoutMs = options.lockTimeoutMs ?? 5_000;
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > 60_000) {
    throw new RangeError('PostgreSQL migration lock timeout must be between 1 and 60000 milliseconds.');
  }
  const migrations = normalizeMigrations(sourceMigrations);
  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError: Error | undefined;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', ADVISORY_LOCK_KEYS);
    await client.query(`CREATE TABLE IF NOT EXISTS ${MIGRATION_LEDGER} (
      migration_id text PRIMARY KEY CHECK (migration_id ~ '^[0-9]{4}_[a-z0-9][a-z0-9-]{0,79}$'),
      checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);

    const historyResult = await client.query(
      `SELECT migration_id, checksum FROM ${MIGRATION_LEDGER} ORDER BY migration_id COLLATE "C"`,
    );
    const history = rowsFromResult<StoredMigration>(historyResult);
    assertAppliedHistory(migrations, history);

    const applied: string[] = [];
    for (const migration of migrations.slice(history.length)) {
      await client.query(migration.sql);
      await client.query(
        `INSERT INTO ${MIGRATION_LEDGER} (migration_id, checksum) VALUES ($1, $2)`,
        [migration.id, migration.checksum],
      );
      applied.push(migration.id);
    }

    await client.query('COMMIT');
    transactionOpen = false;
    return { applied, currentVersion: migrations.at(-1)?.id ?? null };
  } catch (error) {
    if (transactionOpen) releaseError = await rollback(client);
    throw error;
  } finally {
    client.release(releaseError);
  }
}
