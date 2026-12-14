import { resolve } from 'node:path';

export const tenantIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export class DatabaseConfigurationError extends Error {}

export function databaseConfig(env: NodeJS.ProcessEnv = process.env) {
  const driver = env.SQUIRREL_DB_DRIVER ?? 'sqlite';
  const connectionString = env.SQUIRREL_RUNTIME_DATABASE_URL?.trim();
  if (driver === 'sqlite') {
    if (connectionString) throw new DatabaseConfigurationError('Set SQUIRREL_DB_DRIVER=postgres to use SQUIRREL_RUNTIME_DATABASE_URL.');
    return { driver, path: env.SQUIRREL_DB_PATH ?? resolve(process.cwd(), '.squirrel', 'demo.sqlite') } as const;
  }
  if (driver !== 'postgres') throw new DatabaseConfigurationError('SQUIRREL_DB_DRIVER must be sqlite or postgres.');
  if (env.SQUIRREL_DB_PATH?.trim()) throw new DatabaseConfigurationError('Remove SQUIRREL_DB_PATH when using PostgreSQL.');
  if (env.SQUIRREL_MIGRATOR_DATABASE_URL?.trim()) {
    throw new DatabaseConfigurationError('Keep SQUIRREL_MIGRATOR_DATABASE_URL out of the runtime environment.');
  }
  const tenantId = env.SQUIRREL_TENANT_ID;
  if (!tenantId || !tenantIdPattern.test(tenantId)) {
    throw new DatabaseConfigurationError('PostgreSQL requires an explicit SQUIRREL_TENANT_ID.');
  }
  const url = connectionString && URL.canParse(connectionString) ? new URL(connectionString) : null;
  if (!connectionString || !url || !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname || url.pathname.length < 2 || url.username !== 'squirrel_runtime') {
    throw new DatabaseConfigurationError('SQUIRREL_RUNTIME_DATABASE_URL must identify a database and the squirrel_runtime login.');
  }
  return { driver, connectionString, tenantId } as const;
}
