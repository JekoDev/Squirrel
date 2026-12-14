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

Test recovery to a fresh path before replacing an installation. Stop API and worker before a live restore. Select the intended destination with `SQUIRREL_DB_PATH` and supply the matching key file.

```powershell
node scripts/sqlite-maintenance.mjs restore D:\Backups\squirrel-01.sqbak --confirm-restore
```

Restoring revokes sessions in the staged copy. Check accounts, permissions, recovery codes and MFA configuration against changes since the snapshot. Verify the inventory and a fresh login before reopening the service. Existing databases retain two plaintext rollback files in their original directory. Restrict access and expire them under the site's retention policy.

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

The original dump and opened file are plaintext. The archive utility validates bytes only. Restore into an isolated PostgreSQL target, revoke restored sessions and verify access, stock and worker delivery as in the [cutover drill](postgres-migrations.md#application-cutover-drill). Keep the original until the recovery test succeeds.

## Format and limits

Version 1 uses the ASCII marker `SQBAK001`, a randomly generated 12-byte nonce, AES-256-GCM ciphertext and a 16-byte authentication tag. The marker and nonce form the authenticated header. Files must contain 1 byte to 32 GiB of payload. Sealing decrypts the staged archive and checks its SHA-256 digest against the input stream. Verification discards decrypted bytes in memory. Opening writes to a private temporary directory and publishes only after [Node's authenticated decryption check](https://nodejs.org/api/crypto.html#decipherfinaloutputencoding) succeeds.

Publication uses a hard link or, where unsupported, an exclusive file copy. Wait for successful completion before reading the destination. After interruption check for incomplete copies and private staging directories prefixed `.squirrel-archive-` or `.squirrel-snapshot-`. Staging may contain plaintext. File deletion does not guarantee media erasure. Use protected storage and reserve space for staged copies. Authentication does not establish freshness. Track the expected archive date and identity outside the archive.
