# Encrypted database backups

These local commands require Node 24.13 or later. They do not schedule backups, upload them or enforce retention. Use private directories outside the source tree. On Windows, restrict directory access with ACLs before running the commands. On Unix, keep key files readable only by their owner.

## Provision a key once

Set `SQUIRREL_BACKUP_KEY_FILE` in the maintenance process to an absolute path ending in `.key`. The command below creates a new 32-byte random key stored as hex. It refuses to overwrite an existing file.

```powershell
$env:SQUIRREL_BACKUP_KEY_FILE = 'X:\SquirrelKeys\backup-01.key'
node scripts/backup-archive.mjs keygen
```

Store a protected recovery copy independently of the archives. Keep the matching MFA encryption key separately as described in [authenticator key rotation](authenticator-key-rotation.md). Never reuse that key for backups. Record which key version belongs to each backup in the recovery inventory. For rotation, generate a different file and change the maintenance environment for future backups. Keep previous keys available until their last required archive expires.

## SQLite

Set `SQUIRREL_DB_PATH` to the live SQLite path. With the key file selected, create a snapshot and verify the resulting archive.

```powershell
node scripts/sqlite-maintenance.mjs backup --encrypted D:\Backups\squirrel-01.sqbak
node scripts/backup-archive.mjs verify D:\Backups\squirrel-01.sqbak
```

The SQLite command verifies a plaintext snapshot in a temporary directory beside the database. Only the encrypted file goes to the backup destination. Omitting the path with `--encrypted` selects a timestamped archive under `.squirrel/backups`. A destination ending in `.sqbak` also selects encryption. Normal `.sqlite` backups remain plaintext.

Test recovery to a fresh path before replacing an installation. Stop API and worker before a live restore. Select the intended destination with `SQUIRREL_DB_PATH` and supply the matching key file. Use a current-schema snapshot. Never remove WAL or journal files to force a restore. A pending reset in either database requires separate [workspace recovery](workspace-reset.md).

When replacing the existing installation in place, the command selects a new offline generation above both the installed and archived counters. Record the reported generation outside the installation. If the destination is missing an initialized workspace, the command requires an explicit `--generation`. Also provide that option whenever the local counters may be out of date. Choose a number above every previously used generation, including work since the snapshot and previous recovery attempts. The upper limit is 2147483645. If you cannot establish that high-water mark, keep the replacement offline.

```powershell
node scripts/sqlite-maintenance.mjs restore D:\Backups\squirrel-01.sqbak --confirm-restore
```

For a fresh destination append `--generation <number>` with your verified new number. Never run two copies with the same identity against the same external systems.

Restoring revokes sessions and clears saved recovery codes in the staged copy. Pending and processing events, jobs and connector runs are held with `RESTORE_REVIEW`. Compare external receipts before considering a replay. Check accounts, permissions and MFA configuration against changes since the snapshot. Have users replace their recovery codes and recheck physical stock before entering obsolete offline work again. Verify inventory and a fresh login before reopening the service. Existing databases retain two plaintext rollback files in their original directory. Restrict access and expire them under the site's retention policy.

## PostgreSQL custom dumps

Set `SQUIRREL_BACKUP_KEY_FILE` in the maintenance process as above. Choose a new destination for every backup. The PostgreSQL command streams the custom-format dump through encryption, checks the producer exit status and dump signature, then decrypts and compares the staged bytes before publishing. The backup command writes no plaintext dump file. A successful export still needs a restore drill.

For the default Compose project, run from the project root using the existing Compose settings. Replace the project name if the deployment uses a different name. The database container runs its own client as the postgres OS user with the dedicated owner role. The archive stays on the host. Docker Compose is the default. Set `SQUIRREL_COMPOSE_EXE` to an absolute path for a standalone Compose executable.

```sh
node --env-file=.env.postgres scripts/postgres-backup.mjs /backups/squirrel-01.sqbak --compose squirrel-postgres
node scripts/backup-archive.mjs verify /backups/squirrel-01.sqbak
```

For an independently managed database, install a compatible `pg_dump` on PATH. Select the connection using the PostgreSQL client environment, including an explicit `PGDATABASE`, and configure noninteractive authentication. Use an account authorized to export all tenants. The application runtime role is restricted. The following command uses that client environment and does not read Squirrel's API connection URL.

```sh
node scripts/postgres-backup.mjs /backups/squirrel-02.sqbak
```

Retain the server version, schema version, required roles and matching MFA key reference in the recovery inventory. The dump covers a single database. Provision the cluster roles separately. The [local cutover drill](postgres-migrations.md#application-cutover-drill) exercises the Compose path with the original database offline during decryption and restore.

### Existing dumps and recovery

For an already finished, closed dump, use `seal`. Never point it at a live database file. To recover an archive from either method, start at `verify` and open it into a new private location.

```sh
node scripts/backup-archive.mjs seal /private/squirrel.dump /backups/squirrel-01.sqbak
node scripts/backup-archive.mjs verify /backups/squirrel-01.sqbak
node scripts/backup-archive.mjs open /backups/squirrel-01.sqbak /private/recovery.dump
```

The original dump and opened file are plaintext. The archive utility validates bytes only. Keep the original until the recovery test succeeds.

### Replacing a lost PostgreSQL cluster

Use the [application cutover drill](postgres-migrations.md#application-cutover-drill) as the reference for a replacement cluster. This procedure applies to a full PostgreSQL archive from the current schema. A routine update on the original volume does not need this step.

1. Keep the source offline and isolate the replacement. Stop the API, worker and any other writers. Create the runtime role with fresh credentials before restoring the custom dump to an empty database. Restore with `pg_restore --exit-on-error --single-transaction`. Use the original authenticator encryption key for the replacement API.
2. Verify the destination host, database and cluster identity independently against the replacement provisioned for recovery. Use `SELECT current_database(), system_identifier FROM pg_control_system();` on the intended target. The target cluster identifier must differ from the original. Never copy a value blindly from the current connection.
3. Choose a new integer generation above **every generation ever used**, including work after the backup and previous recovery attempts. Keep that high-water mark with your external recovery log. Check `SELECT max(reset_generation) FROM public.tenants;` as a lower bound. The archive alone cannot establish the latest generation. Stop if the generation cannot be established.
4. With the verified replacement database selected through libpq settings, run the following command as the maintenance administrator with full tenant visibility. Supply the verified cluster identifier and the new generation in the two shell variables. The script runs in one transaction. It rejects a mismatched cluster, pending workspace setup or a generation that fails the archive check. On failure keep the services stopped and investigate.

```sh
psql -X -v ON_ERROR_STOP=1 -v target_cluster="$RECOVERY_CLUSTER" \
  -v recovery_generation="$RECOVERY_GENERATION" -f scripts/postgres-after-restore.sql
```

5. The [script](../scripts/postgres-after-restore.sql) revokes active sessions, clears saved recovery codes and changes the offline generation of initialized workspaces. Have users sign in again, replace their recovery codes and reconcile physical stock before recording work from obsolete queues. Review changes to accounts, access grants and MFA made after the backup before allowing access.
6. Review events, background jobs and connector runs held as `RESTORE_REVIEW`. Compare external receipts before considering any replay. Check pending approvals, email drafts, schedules and external AI budgets against the latest records before reconnecting providers or starting workers. Keep outgoing connections disabled until reconciliation is complete. Test restricted accounts, MFA, stock and a new event through the replacement API before switching traffic.

## Format and limits

Version 1 uses the ASCII marker `SQBAK001`, a randomly generated 12-byte nonce, AES-256-GCM ciphertext and a 16-byte authentication tag. The marker and nonce form the authenticated header. Files must contain 1 byte to 32 GiB of payload. Sealing decrypts the staged archive and checks its SHA-256 digest against the input stream. Verification discards decrypted bytes in memory. Opening writes to a private temporary directory and publishes only after [Node's authenticated decryption check](https://nodejs.org/api/crypto.html#decipherfinaloutputencoding) succeeds.

Publication uses a hard link or, where unsupported, an exclusive file copy. Wait for successful completion before reading the destination. After interruption check for incomplete copies and private staging directories prefixed `.squirrel-archive-` or `.squirrel-snapshot-`. Staging may contain plaintext. File deletion does not guarantee media erasure. Use protected storage and reserve space for staged copies. Authentication does not establish freshness. Track the expected archive date and identity outside the archive.
