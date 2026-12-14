# Rotate the authenticator encryption key

This offline operation re-encrypts all enrolled accounts across **all tenants**, including disabled accounts. It preserves authenticator seeds and accepted time counters. Users retain their existing app setup. Use this procedure for planned key changes. If an attacker may have obtained both a key and the encrypted seeds, investigate the incident and replace the affected personal secrets. Re-encrypting them cannot invalidate copies.

## Before maintenance

1. Stop every API instance and prevent automatic restarts. Keep the service offline throughout the change. Database locks only cover the transaction itself. An old instance could otherwise enroll accounts with the retired key after commit.
2. Take a consistent backup and verify that the matching original key is recoverable from separate storage. Keep old keys available to authorized backup operators for the lifetime of the backups they protect.
3. Use a dedicated maintenance process with the current project dependencies. Inject secrets through the process environment. The command does not load a project environment file. Do not pass keys in command arguments or print the environment.
4. Set `SQUIRREL_TOTP_KEY` to the current key and `SQUIRREL_NEXT_TOTP_KEY` to an independent, securely generated 32-byte value encoded as 64 hex characters. Back up the new key separately. Unset `SQUIRREL_RUNTIME_DATABASE_URL`.

| Driver | Maintenance environment |
| --- | --- |
| SQLite | Set `SQUIRREL_DB_DRIVER=sqlite` and `SQUIRREL_DB_PATH` to the existing migrated file. Leave the migrator URL unset. |
| PostgreSQL | Set `SQUIRREL_DB_DRIVER=postgres` and `SQUIRREL_MIGRATOR_DATABASE_URL` to the intended database with maintenance credentials that can see and update every account. Unset the SQLite path. A restricted runtime role or an owner subject to forced row policies cannot run this operation. Do not grant the API additional rights. |

## Preview and commit

Run `pnpm db:rotate-totp`. The read-only preview authenticates every enrolled record using the current key and prints a count and confirmation fingerprint. Compare the count with the expected number of enrolled accounts. Stop if it is unexpected. Never use a preview from another database.

Run `pnpm db:rotate-totp --apply <fingerprint>` with the exact returned fingerprint. The command checks the preview again, re-encrypts the records, then reads them back and compares the underlying seeds and counters before committing. A mismatch aborts the transaction. Record the outcome and count in the maintenance log. Do not record either key, account details or authenticator secrets.

After a successful commit, set the API's `SQUIRREL_TOTP_KEY` to the **new** key everywhere. Remove the next-key setting and maintenance credentials from the environment before starting the API. Sign in with an enrolled test account using a fresh code. A setup started before rotation must be restarted.

## Interrupted operation or rollback

Keep the API stopped. A disconnected client may have missed the commit acknowledgement. With enrolled accounts present, run a read-only preview with each key as the current key and the other as the proposed replacement. Only the key that authenticates every entry should succeed. If neither succeeds, inspect the backup and database selection before making further changes. An empty enrollment set cannot distinguish the keys.

If the new key is active and a rollback is necessary, swap current and next values, run a new preview and apply its fingerprint. Restore the matching API configuration. If restoring a database backup instead, use the key that protected it at backup time and account for any newer changes that would be lost.
