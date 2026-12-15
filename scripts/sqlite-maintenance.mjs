import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { archive } from './backup-archive.mjs';
import { holdRestoredWork } from './sqlite-recovery.mjs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const defaultDatabasePath = resolve(process.cwd(), '.squirrel', 'demo.sqlite');

function normalizedPath(value) {
  const absolute = resolve(value);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function requireDifferentFiles(sourcePath, destinationPath) {
  if (normalizedPath(sourcePath) === normalizedPath(destinationPath)) {
    throw new Error('The backup and database paths must be different files.');
  }
}

function validateDatabaseFile(path) {
  if (!existsSync(path)) throw new Error(`Database file does not exist: ${path}`);
  const db = new DatabaseSync(path);
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`SQLite integrity check failed for ${path}.`);
    }
    const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyViolations.length > 0) {
      throw new Error(`SQLite foreign-key check found ${foreignKeyViolations.length} violation(s) in ${path}.`);
    }
    const applicationTables = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((row) => row.name));
    if (!applicationTables.has('tenants') || !applicationTables.has('app_migrations')) {
      throw new Error(`The file is not a Squirrel database: ${path}`);
    }
  } finally {
    db.close();
  }
}

function sqlString(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

export function backupDatabase(sourcePath, destinationPath) {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);
  requireDifferentFiles(source, destination);
  if (existsSync(destination)) throw new Error(`Backup already exists; choose a new path: ${destination}`);
  if (/\.sqbak$/i.test(destination)) {
    return withSnapshot(source, file => archive('seal',backupDatabase(source,file),destination));
  }
  mkdirSync(dirname(destination), { recursive: true, mode:0o700 });
  validateDatabaseFile(source);

  const db = new DatabaseSync(source);
  let created=false;
  try {
    // VACUUM INTO accepts an empty file. Reserve it privately before SQLite writes any bytes.
    closeSync(openSync(destination,'wx',0o600));
    created=true;
    db.exec(`VACUUM INTO ${sqlString(destination)}`);
  } catch (error) {
    if(created)rmSync(destination, { force: true });
    throw error;
  } finally {
    db.close();
  }

  try {
    validateDatabaseFile(destination);
  } catch (error) {
    rmSync(destination, { force: true });
    throw error;
  }
  return destination;
}

function checkpointAndRequireOffline(databasePath) {
  // Linux allows renaming a file even while SQLite has an idle handle open.
  // Before the first query that connection may have no WAL side files yet.
  if (process.platform === 'linux') {
    const target = statSync(databasePath, {bigint:true});
    for (const entry of readdirSync('/proc/self/fd')) {
      const open = statSync('/proc/self/fd/'+entry, {bigint:true,throwIfNoEntry:false});
      if (open && open.dev === target.dev && open.ino === target.ino)
        throw new Error('Database file is in use. Stop the API and worker before restoring it.');
    }
  }
  const db = new DatabaseSync(databasePath);
  try {
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (Number(checkpoint?.busy ?? 0) !== 0) {
      throw new Error('The database is busy. Stop the API and worker before restoring it.');
    }
  } finally {
    db.close();
  }
  if (existsSync(`${databasePath}-wal`) || existsSync(`${databasePath}-shm`)) {
    throw new Error('The database still appears to be open. Stop the API and worker, then retry the restore.');
  }
}

function withSnapshot(database, operation) {
  mkdirSync(dirname(database),{recursive:true,mode:0o700});
  const dir = mkdtempSync(join(dirname(database),'.squirrel-snapshot-'));
  try { return operation(join(dir,'snapshot.sqlite')); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

function recoveryState(db) {
  if(db.prepare('SELECT 1 FROM pending_reset_setup LIMIT 1').get())
    throw new Error('Pending workspace reset requires separate recovery review.');
  return db.prepare(`SELECT id,reset_generation AS generation,
    EXISTS(SELECT 1 FROM user_accounts WHERE tenant_id=tenants.id) AS initialized FROM tenants`).all();
}

function prepareRestoredDatabase(path,safetyCopy,recoveryGeneration) {
  let prior=[];
  if(safetyCopy){
    const previous=new DatabaseSync(safetyCopy,{readOnly:true});
    try { prior=recoveryState(previous); }
    finally { previous.close(); }
  }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema = OFF; BEGIN IMMEDIATE');
    const archived=recoveryState(db);
    const known=new Set(prior.filter(t=>t.initialized).map(t=>t.id));
    const initialized=archived.filter(t=>t.initialized);
    if(recoveryGeneration===undefined && initialized.some(t=>!known.has(t.id)))
      throw new Error('Missing previous workspace. Supply --generation above every generation previously used.');
    const highest=[...prior,...archived].reduce((max,t)=>Math.max(max,t.generation),0);
    const generation=recoveryGeneration===undefined?highest+1:recoveryGeneration;
    if(!Number.isSafeInteger(generation)||generation<=highest||generation>2147483645)
      throw new Error('Recovery generation must exceed both the installed and archived generations and leave room for a reset.');
    const revokedSessions=db.prepare('UPDATE auth_sessions SET revoked_at=?,reset_grant_hash=NULL WHERE revoked_at IS NULL')
      .run(new Date().toISOString()).changes;
    db.exec('UPDATE user_accounts SET recovery_hash=NULL WHERE recovery_hash IS NOT NULL');
    const held=holdRestoredWork(db);
    db.prepare(`UPDATE tenants SET reset_generation=? WHERE EXISTS
      (SELECT 1 FROM user_accounts WHERE tenant_id=tenants.id)`).run(generation);
    db.exec('COMMIT');
    return {revokedSessions,held,generation:initialized.length?generation:null};
  } finally {
    db.close();
  }
}

export function restoreDatabase(backupPath, databasePath, { confirmRestore = false,recoveryGeneration } = {}) {
  if (!confirmRestore) throw new Error('Restore requires explicit confirmation. Pass --confirm-restore after stopping the API and worker.');
  const backup = resolve(backupPath);
  const destination = resolve(databasePath);
  requireDifferentFiles(backup, destination);
  if (/\.sqbak$/i.test(backup)) {
    return withSnapshot(destination, file => {
      archive('open',backup,file);
      return restoreDatabase(file,destination,{confirmRestore:true,recoveryGeneration});
    });
  }
  if(['-wal','-shm','-journal'].some(suffix=>existsSync(backup+suffix)))
    throw new Error('Use a closed SQLite snapshot without side files. Do not copy a live database.');
  validateDatabaseFile(backup);
  mkdirSync(dirname(destination), { recursive: true, mode:0o700 });

  let safetyBackupPath = null;
  let displacedPath = null;
  const uniqueSuffix = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}`;
  if (existsSync(destination)) {
    safetyBackupPath = `${destination}.pre-restore-${uniqueSuffix}.sqlite`;
    backupDatabase(destination, safetyBackupPath);
    checkpointAndRequireOffline(destination);
    displacedPath = `${destination}.replaced-${uniqueSuffix}.sqlite`;
  }

  const stagingPath = `${destination}.restore-${uniqueSuffix}.sqlite`;
  if (['-wal','-shm','-journal'].some(suffix=>existsSync(destination+suffix))) {
    throw new Error('Database side files remain. Stop the API and worker and review the database before restoring.');
  }
  let recovery;
  copyFileSync(backup, stagingPath,constants.COPYFILE_EXCL);
  try {
    if(process.platform!=='win32')chmodSync(stagingPath,0o600);
    validateDatabaseFile(stagingPath);
    recovery = prepareRestoredDatabase(stagingPath,safetyBackupPath,recoveryGeneration);
    checkpointAndRequireOffline(stagingPath);
    validateDatabaseFile(stagingPath);
  } catch (error) {
    rmSync(stagingPath, { force: true });
    throw error;
  }

  if (displacedPath) {
    try {
      renameSync(destination, displacedPath);
    } catch (error) {
      rmSync(stagingPath, { force: true });
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (['EBUSY', 'EACCES', 'EPERM'].includes(code)) {
        throw new Error(`Could not replace the database file (${code}). Stop the API and worker, then retry. The pre-restore safety backup is at ${safetyBackupPath}.`, { cause: error });
      }
      throw error;
    }
  }
  try {
    renameSync(stagingPath, destination);
    validateDatabaseFile(destination);
  } catch (error) {
    rmSync(destination, { force: true });
    if (displacedPath && existsSync(displacedPath)) renameSync(displacedPath, destination);
    rmSync(stagingPath, { force: true });
    throw error;
  }

  return { databasePath: destination, safetyBackupPath, replacedDatabasePath: displacedPath, ...recovery };
}

function printUsage() {
  console.log(`Usage:
  pnpm db:backup [--encrypted] [destination.sqlite or destination.sqbak]
  pnpm db:restore <backup.sqlite or backup.sqbak> --confirm-restore [--generation <number>]

The live database defaults to ${defaultDatabasePath}. Set SQUIRREL_DB_PATH to use another file.`);
}

function main() {
  const [command, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  const databasePath = resolve(process.env.SQUIRREL_DB_PATH || defaultDatabasePath);
  if (command === 'backup') {
    const timestamp = new Date().toISOString().replaceAll(':', '-');
    const encrypted = args.includes('--encrypted');
    const paths = args.filter(arg=>arg!=='--encrypted');
    if (paths.length > 1 || paths[0]?.startsWith('-')) throw new Error('Invalid backup arguments.');
    const extension = encrypted ? 'sqbak' : 'sqlite';
    const destination = resolve(paths[0] || resolve(process.cwd(), '.squirrel', 'backups', `squirrel-${timestamp}.${extension}`));
    if (encrypted && !destination.endsWith('.sqbak')) throw new Error('Encrypted archives require the .sqbak extension.');
    console.log(`Created verified backup: ${backupDatabase(databasePath, destination)}`);
    return;
  }
  if (command === 'restore') {
    const options=args.filter(arg=>arg!=='--confirm-restore');
    const index=options.indexOf('--generation');
    let recoveryGeneration;
    if(index>=0){
      const value=options.splice(index,2)[1];
      if(!/^[1-9][0-9]{0,9}$/.test(value??''))throw new Error('Invalid --generation value.');
      recoveryGeneration=Number(value);
    }
    const [backupPath]=options;
    if (!backupPath || backupPath.startsWith('-') || options.length!==1 || !args.includes('--confirm-restore')) {
      printUsage();
      throw new Error('Provide a backup path and --confirm-restore. Stop the API and worker first.');
    }
    const restored = restoreDatabase(backupPath, databasePath, { confirmRestore: true,recoveryGeneration });
    console.log(`Restored database: ${restored.databasePath}`);
    console.log(`Revoked restored sessions: ${restored.revokedSessions}`);
    if(restored.generation!==null)console.log('Offline generation:',restored.generation);
    console.log('Held for recovery review:',restored.held);
    if (restored.safetyBackupPath) console.log(`Pre-restore safety backup: ${restored.safetyBackupPath}`);
    if (restored.replacedDatabasePath) console.log(`Previous database file retained at: ${restored.replacedDatabasePath}`);
    return;
  }
  printUsage();
  if (command !== '--help' && command !== '-h') throw new Error('Choose the backup or restore command.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
