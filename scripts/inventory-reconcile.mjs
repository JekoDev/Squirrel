import { inventoryChecks } from './inventory-checks.mjs';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const databasePath = resolve(process.env.SQUIRREL_DB_PATH || '.squirrel/demo.sqlite');
if (!existsSync(databasePath)) {
  process.stderr.write(`Inventory database not found: ${databasePath}\n`);
  process.exitCode = 2;
} else {
  let db;
  try {
    db = new DatabaseSync(databasePath);
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1500;');
    const results = inventoryChecks(db);
    const mismatchCount = results.reduce((sum, check) => sum + check.mismatches.length, 0);
    process.stdout.write(`${JSON.stringify({ database: databasePath, readOnly: true, mismatchCount, checks: results }, null, 2)}\n`);
    if (mismatchCount > 0) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`Inventory reconciliation failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  } finally {
    db?.close();
  }
}
