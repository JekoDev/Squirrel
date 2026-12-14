export interface PostgresQueryClient {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
}

export interface PostgresTransactionClient extends PostgresQueryClient {
  release(error?: Error | boolean): void;
}

export interface PostgresConnectionPool {
  connect(): Promise<PostgresTransactionClient>;
}

/**
 * Run work on one checked-out connection with a transaction-local tenant GUC.
 * The callback must use this client for every query in the transaction.
 */
export async function withPostgresTenantTransaction<T>(
  pool: PostgresConnectionPool,
  tenantId: string,
  work: (client: PostgresQueryClient) => Promise<T>,
  mode?: 'read-snapshot' | 'write-snapshot' | 'maintenance',
): Promise<T> {
  if (!tenantId || tenantId.trim() !== tenantId || tenantId.length > 200) {
    throw new TypeError('tenantId must contain 1–200 non-whitespace-edge characters.');
  }

  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError: Error | undefined;
  try {
    await client.query(mode === 'read-snapshot' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
      : mode === 'write-snapshot' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ'
      : mode === 'maintenance' ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN');
    transactionOpen = true;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await work(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        releaseError = rollbackError instanceof Error ? rollbackError : new Error('PostgreSQL rollback failed.');
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

/**
 * Resolve exactly one session hash before the tenant is known. The session
 * lookup RLS policy must expose only the row matching this transaction-local
 * value; callers must not use this context for any write.
 */
export async function withPostgresSessionLookupTransaction<T>(
  pool: PostgresConnectionPool,
  sessionTokenHash: string,
  work: (client: PostgresQueryClient) => Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]{64}$/.test(sessionTokenHash)) {
    throw new TypeError('sessionTokenHash must be a lowercase SHA-256 digest.');
  }

  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError: Error | undefined;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query("SELECT set_config('app.session_token_hash', $1, true)", [sessionTokenHash]);
    const result = await work(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        releaseError = rollbackError instanceof Error ? rollbackError : new Error('PostgreSQL rollback failed.');
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
