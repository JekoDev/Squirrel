import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';

// SQLite transactions belong to a connection, even across awaited audit writes.
const tails = new WeakMap<DatabaseSync, Promise<void>>();
const owners = new AsyncLocalStorage<ReadonlySet<DatabaseSync>>();

export async function sqliteTransaction<T>(db: DatabaseSync, work: () => T | Promise<T>, mode?: 'read-snapshot'): Promise<T> {
  const inherited = owners.getStore();
  if (inherited?.has(db)) throw new Error('Nested SQLite transaction: use the current transaction client.');
  const previous = tails.get(db);
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  tails.set(db, promise);
  try {
    if (previous) await previous;
    db.exec(mode === 'read-snapshot' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    const active = new Set(inherited).add(db);
    try {
      const result = await owners.run(active, work);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally {
      active.delete(db);
    }
  } finally {
    if (tails.get(db) === promise) tails.delete(db);
    release();
  }
}
