import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { backupDatabase, restoreDatabase } from '../scripts/sqlite-maintenance.mjs';

function cleanDirectoryFiles(directory) {
  const resolvedDirectory = resolve(directory);
  for (const name of readdirSync(resolvedDirectory)) {
    const path = resolve(resolvedDirectory, name);
    assert.equal(dirname(path), resolvedDirectory);
    assert.ok(lstatSync(path).isFile(), `unexpected non-file in ${resolvedDirectory}`);
    rmSync(path);
  }
  rmdirSync(resolvedDirectory);
}

test('SQLite maintenance verifies backups and preserves a pre-restore safety copy', () => {
  const directory = mkdtempSync(join(process.cwd(), '.sqlite-maintenance-test-'));
  const databasePath = join(directory, 'demo.sqlite');
  const backupPath = join(directory, "customer's-backup.sqlite");
  try {
    createDatabase(databasePath).close();
    const original = new DatabaseSync(databasePath);
    const originalTenantName = original.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name;
    original.close();

    assert.equal(backupDatabase(databasePath, backupPath), backupPath);
    assert.throws(() => backupDatabase(databasePath, backupPath), /Backup already exists/);
    assert.throws(() => restoreDatabase(backupPath, databasePath), /explicit confirmation/);

    const changed = new DatabaseSync(databasePath);
    changed.prepare('UPDATE tenants SET name = ? WHERE id = ?').run('Changed after backup', DEMO_TENANT_ID);
    changed.close();

    const restored = restoreDatabase(backupPath, databasePath, { confirmRestore: true });
    assert.equal(restored.databasePath, databasePath);
    assert.ok(restored.safetyBackupPath && existsSync(restored.safetyBackupPath));
    assert.ok(restored.replacedDatabasePath && existsSync(restored.replacedDatabasePath));

    const restoredDb = new DatabaseSync(databasePath);
    try {
      assert.equal(restoredDb.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name, originalTenantName);
      assert.equal(restoredDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(restoredDb.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      restoredDb.close();
    }

    const safetyDb = new DatabaseSync(restored.safetyBackupPath);
    try {
      assert.equal(safetyDb.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name, 'Changed after backup');
    } finally {
      safetyDb.close();
    }
  } finally {
    cleanDirectoryFiles(directory);
  }
});

test('SQLite restore refuses to replace a database that still has open connections', () => {
  const directory = mkdtempSync(join(process.cwd(), '.sqlite-maintenance-test-'));
  const databasePath = join(directory, 'demo.sqlite');
  const backupPath = join(directory, 'backup.sqlite');
  let openDb;
  try {
    createDatabase(databasePath).close();
    backupDatabase(databasePath, backupPath);
    openDb = new DatabaseSync(databasePath);
    assert.throws(() => restoreDatabase(backupPath, databasePath, { confirmRestore: true }), /Stop the API and worker/);
    openDb.close();
    openDb = undefined;
  } finally {
    openDb?.close();
    cleanDirectoryFiles(directory);
  }
});
