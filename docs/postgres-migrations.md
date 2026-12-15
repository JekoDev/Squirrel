# PostgreSQL migration runner

Migration 0047 adds per-account external model grants and daily usage with forced tenant row security and the workspace write guard. Reapply the runtime and reset operator grants. Before rollout, review the [new access defaults](brain.md#external-model-access-and-daily-input-limits) with workspace admins. Non-admin accounts now require explicit authorization for each external model.

Migration 0045 stores one reorder schedule per warehouse with forced row security and the workspace write guard. Reapply the runtime and reset operator grants. Keep the worker running for scheduled checks. Reorder approval creates an internal purchase order only.

Migration 0044 adds the durable workspace reset log and a transaction-scoped exception for journal deletion by the maintenance operator. Reapply the runtime grants. For opt-in reset tests only, provision a dedicated login and apply [the operator grants](../scripts/postgres-grant-reset.sql) separately. Keep its credentials out of the web API. See [operator setup and outcome checks](workspace-reset.md#postgresql-einrichten).

Migration 0043 adds the tenant-scoped `pending_reset_setup` table with forced row-level security and the workspace write guard. Reapply the runtime grants after migrating. The API can read and consume pending codes. Only a separate operator can issue or renew them.

Migration 0042 adds a row trigger to the workspace tables. Writers take a shared transaction advisory lock for the affected tenant. A [guarded backup](workspace-reset.md#sicherung-unter-wartungssperre) takes the exclusive lock. No additional runtime grants are required. When adding a tenant table, include the same trigger in its migration and update the reviewed reset manifest. The probe refuses to run with missing guards.

Migration 0041 adds a workspace generation counter and a nullable session confirmation digest. Refresh the [runtime grants](../scripts/postgres-grant-runtime.sql) before running the new API. The runtime can replace or clear the session digest. It cannot update the workspace generation. Existing sessions start with no confirmation. Previously generated workspace probe archives need their matching schema version.

Migration 0040 adds the tenant-scoped external chat history with forced row-level security. Reapply [runtime grants](../scripts/postgres-grant-runtime.sql) and review [retention and key provisioning](brain.md#optional-history-of-external-chat-requests). The runtime can update only the sealed payload and outcome, and delete records during cleanup.

Migration 0039 adds order confirmations with one snapshot per tenant and order. The runtime has SELECT and INSERT access only. Reapply [runtime grants](../scripts/postgres-grant-runtime.sql). Protect and retain these snapshots with the order data because they contain customer names and prices.

Migration 0038 adds `tenant_brain_remote_selection` under forced tenant isolation. Refresh [runtime grants](../scripts/postgres-grant-runtime.sql) after migration. The row contains the selected destination digest, administrator ID and timestamp. The last local configuration remains separate. See [Brain profiles](brain.md#offer-multiple-external-models-to-a-workspace) for the operator settings needed after a restore.

Migration 0037 adds tenant-scoped `user_messages` and `message_deliveries`. Reapply the runtime grants to enable reading and inserting messages and deliveries, and updating delivery timestamps only. Tenant policies apply to both tables. Participant restrictions are enforced in the application queries. Message content remains in database records and backups, so protect both accordingly.

Migration 0036 adds nullable `context_note` columns on products, lots and locations. Reapply [runtime grants](../scripts/postgres-grant-runtime.sql) to allow updates to these columns. Each field stores the current plain text note with its author, timestamp and revision. Clearing a note retains an empty revision to prevent stale writes. The audit event records actor, target, time, revision change and deletion status. It omits free text. Restoring previous note text from the audit log is therefore unsupported.

Migration 0035 adds independent handling flags and revision counters to products and lots. Existing rows start with no markers and revision 1. Apply [runtime grants](../scripts/postgres-grant-runtime.sql) after migration to permit updates to these two columns. Lot codes, expiry dates and product associations remain outside this grant. Refresh offline snapshots before relying on marker display.

For the workspace reset preview, apply the current [runtime grants](../scripts/postgres-grant-runtime.sql) after migrations. The runtime can select only the tenant ID column of the audit log under forced row-level security. Counting records does not require the audit payload. On older installations without this column grant, the preview returns `schema_review_required` and omits the counts.

`@squirrel/db` exports `runPostgresMigrations(pool, migrations, options)`. It accepts a pool that implements the small `PostgresConnectionPool` interface, so a `pg.Pool` can be supplied without coupling this package to one driver.

Each migration has a stable ID such as `0001_core-tables` and a SQL string. The runner sorts IDs with ASCII code-point ordering and reads the ledger with PostgreSQL's `C` collation, so runtime locale and database collation cannot reorder the history. It normalizes line endings, hashes the SQL with SHA-256, and records the checksum in `public.squirrel_schema_migrations`. It applies all pending migrations in one transaction under a transaction-scoped PostgreSQL advisory lock. The default lock timeout is five seconds and can be set from 1 to 60,000 milliseconds. Reordered, removed, changed, duplicated, or gapped applied migrations fail closed.

Migrations are forward-only SQL files. Do not include `BEGIN`, `COMMIT`, or `ROLLBACK`; the runner owns the transaction. Transaction-incompatible statements such as `CREATE INDEX CONCURRENTLY` require a separately designed migration path. Keep migration SQL deterministic and reviewed. The lock prevents two application instances from applying the same pending migration concurrently.

Use a pool authenticated as the migration owner. Never run schema changes through the application runtime role. The runtime role must remain a separate non-superuser role without `BYPASSRLS`; tenant policies and data permissions are separate from this migration ledger.

## Running migrations

The API package provides `db:migrate:postgres`. Set `SQUIRREL_MIGRATOR_DATABASE_URL` in the root `.env` or process environment to a connection URL for the separate migration-owner role, then run `pnpm db:migrate:postgres`. The package command loads the root `.env` when present, loads the checked-in migration directory, uses a single-connection pool, applies pending migrations and prints only the applied IDs and current version. It redacts connection URLs and password fields in error messages. Keep the URL in the deployment secret store; do not commit its value to source control.

The runtime grant template is `scripts/postgres-grant-runtime.sql`. Run it only on a database dedicated to Squirrel, as a database administrator or a role with the needed grant options on the `public` schema and every affected object. First create a fresh `squirrel_runtime` role with `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION` and `NOBYPASSRLS`; set its password using the database's secure credential workflow. Then run the grant script after applying migrations with `ON_ERROR_STOP` enabled. It is transactional, rejects elevated role attributes, role memberships and ownership of the database or checked object types; clears existing `PUBLIC` and direct table, sequence, function and schema grants in `public`; and grants the current identity, warehouse-request, catalog and Brain-provider-settings operations plus customer and order creation, reservation and balance updates, append-only movements and serial identities, pick confirmations, package shipments, lot creation, receipts and pending inspections. Review database-wide and other-schema privileges separately. The migration-owner URL and eventual application-runtime URL must use different roles. Role creation and password provisioning remain operator-managed.

## Live integration coverage

Run `node scripts/test-postgres-local.mjs` as a non-root user with PostgreSQL 16 binaries on PATH, or set `SQUIRREL_TEST_PG_BIN` to the directory containing initdb and pg_ctl. Add `--full` to run the entire suite against the same disposable test cluster. The runner creates a fresh temporary data directory, generates independent credentials, uses SCRAM authentication on IPv4 loopback, and stops the server before deleting its data. It does not use a configured production database.

On 2026-12-13 a Windows run against PostgreSQL 16.16 passed after correcting product column grants, revoked-session fixtures, tenant account expectations and the foreign-key test for invalid lot balances. GitHub CI and the production API database switch remain open.

`tests/postgres-auth.integration.test.mjs` runs against a disposable PostgreSQL database when the test-only `SQUIRREL_TEST_POSTGRES_DISPOSABLE=true`, `SQUIRREL_TEST_POSTGRES_ADMIN_URL` and `SQUIRREL_TEST_POSTGRES_RUNTIME_URL` variables are set. It accepts only a database named `squirrel_test`, requires an empty `public` schema and a fresh `squirrel_runtime` role, applies all checked-in migrations, grants the runtime permissions, and checks session lookup, tenant isolation, forced RLS, denied cross-tenant writes, same-tenant advisory-lock serialization, auth throttling, warehouse grants, catalog operations, Brain provider-settings operations, lot/movement/serial evidence, and atomic audit/outbox transactions. It drops only the named Squirrel tables and the runtime role it created. GitHub Actions provides a temporary PostgreSQL 16 service for this suite; the workflow has not yet run on GitHub.

## Current limit

The order adapter also supports picker lists, assignment and unassignment using the existing task columns. Assignment locks the order before the task, checks the expected version and preserves work in progress when a pick already exists. The actor and selected picker stay locked with their relevant grants until commit.

Migration 0015 adds pick confirmation records and an order transition guard. The runtime can read confirmations and cancel open orders after releasing active reservations. Picked or shipped lines prevent cancellation. Backorder allocation and cancellation lock the same order and then products in deterministic order. Migration 0016 links new confirmations to transfer movements and binds serial evidence to both the movement and reservation. Legacy confirmations may lack a movement ID. The live test uses the shared pick route with the runtime role. The runtime can insert balances and change quantities and versions within a tenant. Movement records and serial links permit inserts only in addition to reads.

Migration 0017 links package allocations to the order line and pick, and serial allocations to the exact picked unit. Voiding a package releases its assigned serials and retains the original contents and reason. Each shipped allocation references a unique movement. A trigger checks movement evidence before a package can transition to shipped. An order can close as shipped only after every requested quantity is shipped with package evidence and no active reservations remain. Reapply the runtime grants after migration.

Migration 0018 adds tenant-isolated customer returns. Each return references the order line and the exact product, lot, location, movement and quantity under inspection. Returnable quantity comes from linked shipment movements less previous receipts. Serial returns require the matching shipment to be the latest movement. Direct receipts and returns share balance, capacity and pending quality inspection handling. The runtime can insert lots and serial identities but cannot edit or delete them. Reapply the runtime grants after migration.

Migration 0019 adds warehouse-scoped putaway tasks, serial assignments and rejected-stock dispositions. The runtime can record inspection outcomes and update task progress. Held and rejected quantities move to quarantine. Releasing a hold creates a task for the accepted quantity at the receiving destination. Expired stock may only be put away into quarantine. Apply the updated runtime grants after the migration.

Manual transfers use the existing inventory ledger and task tables. Both warehouses require edit rights. A receiving transfer must stay inside the warehouse. Serial transfers check the latest movement, inspection and active reservation. Quantity transfers use the product rotation policy and exclude reserved and pending units. A multi-lot transfer commits balances, task updates, movement records, audit and replay data together.

Migration 0020 records cycle counts and their decisions separately. The runtime can insert and read both but cannot edit a submitted snapshot. Each count has at most one decision. Approval rechecks the lot version, reserved quantity, quarantine holds and serial evidence under the product lock. Serial replacements record separate loss and gain movements. Only units lost through a physical count may be recovered this way. Reapply runtime grants after migration.

Migration 0021 adds tenant-scoped purchase orders, lines and receipt evidence. The adapter checks configured supplier minimums and multiples and records offer snapshots. Updates, cancellation and receipts lock the header. Each receipt links the ordered product and line to the exact movement and pending inspection. Apply the updated runtime grants after migration.

Migration 0022 stores the outstanding and observed quantities, original line and warehouse details and resolution history. Apply the updated runtime grants after migration. Report, resolve and order edits lock the order header first. Open reports prevent supplier or warehouse changes and removal or product changes on affected lines. Resolution requires the current version and does not change inventory.

Migration 0023 adds advance shipment notices and their lines. Reapply runtime grants after migration. Packages are immutable JSONB snapshots validated with the same code as SQLite. The order header lock serializes announcements, transitions and purchase-order edits. Announced and arrived quantities count toward the ordered limit. Cancelled notices retain the line reference but release the committed amount. Physical receipt remains a separate scanned operation.

Supplier offer editing uses the existing tables from migration 0008. Reapply scripts/postgres-grant-runtime.sql to enable insert, delete and updates of offer terms and version metadata. No extra migration is needed. The adapter locks the product before replacing offers, just as order creation locks the product before reading the terms. A no-op keeps the product version unchanged. The product version, offer changes, audit entry and outbox event commit together. Offer changes alone never rewrite purchase orders. Editing an unreceived order line looks up the current terms again. Received lines retain their terms.

Migration 0024 adds tenant-scoped background jobs for approval expiry and workflow schedules. Reapply scripts/postgres-grant-runtime.sql after migration. The runtime can select outbox and job rows and update delivery state. It cannot change stored payloads or delete queue rows. A PostgresWorkflowQueueRepository instance serves one tenant. Claims lock only available rows with FOR UPDATE SKIP LOCKED. Workers must use distinct IDs per process. Expired claims can be recovered within the attempt budget. Admin replay resets attempts and writes an audit event in the same transaction. Use PostgresJobScheduler on the business transaction client when creating or cancelling jobs alongside workflow changes. The default worker profile uses SQLite.

Migration 0034 adds workflow archiving. Apply it before deploying the updated API and reapply `scripts/postgres-grant-runtime.sql` so the runtime role can update `archived_at`. No DELETE grant is needed.

Migration 0025 adds the current workflow registry and immutable versions. Admin writes lock the current version and replace pending schedule jobs atomically with the version and audit record. Workers reject superseded ticks. Migration 0026 adds runs, steps, approvals and notifications. Reapply scripts/postgres-grant-runtime.sql after both migrations. Each runtime instance is tenant-bound. A workflow and source event pair can create one run. Decisions resume the stored definition and event snapshots even if the workflow later changes. Scheduled events use the deterministic job event ID for both the audit and outbox records. A late interval tick schedules the next future occurrence.

Migration 0026 also adds a stored generated column to audit_log and replaces the actor foreign key. Plan for the table rewrite and lock before upgrading an existing deployment. Only automated workflow approval expiry with actor system:workflow-expirer, action workflow.approval.expired and resource workflow_approval may omit an account reference. All other events retain the tenant-scoped account constraint.

Order reads use the existing order, allocation, pick, shipment and return tables. The warehouse filter runs before the 50-order limit. Exact order-number lookups bypass the recent-order window. Related records are loaded in batches within one read-only snapshot. Packable serials require the pick to be the latest movement. Returnable serials require a matching shipment on that line as the latest movement and no prior return on the line.

The stock dashboard, inventory, movements, movement and capacity reports and their CSV exports use the existing inventory tables. Dashboard queries run in one tenant-scoped read-only REPEATABLE READ transaction. Warehouse transfers require visibility of both endpoints. Movement reports group timestamps by UTC day. Replenishment counts outstanding purchase quantities, pending inspections and accepted stock in receiving separately. The shared calculation applies supplier minimums and pack sizes after calculating the deficit.

The disposable suite mounts the Fastify authentication, account, customer, supplier, product supplier offer, purchase order, direct receipt, return, inspection, putaway, transfer, count, order fulfillment and warehouse request routes on PostgreSQL repositories. It uses a fresh tenant and the restricted runtime pool for all route operations. The warehouse directory checks account activity, current role, tenant, warehouse grants and location or order ownership. Warehouse resolution covers purchase orders and receiving locations. Both processes default to SQLite.

Migration 0013 adds the customer directory, creation replay records, orders and order lines. Creation stores the original response including contact fields in the tenant-scoped replay table. Treat that table as customer data in retention and backup procedures. Audit and outbox details contain identifiers or changed field names. Migration 0014 enables order and line inserts and adds reservation, inspection, serial allocation, pick task and idempotency tables. Balance updates are limited to reserved quantity, version and timestamp. The application locks products in ID order within each order transaction.

The checked-in migrations cover tenants, identity, sessions, warehouse grants, login throttles, audit/outbox, catalog, Brain provider settings, lots, inventory movements and initial serial identity/movement evidence. Tenant-scoped tables use forced RLS. `loadPostgresMigrations()` loads the checked-in SQL files; the auth repository, warehouse-access-request repository, catalog repository, Brain provider-settings repository and shared audit writer implement only their documented slices. Tenant-scoped transaction advisory locks, keyed from a SHA-256 digest, serialize first-admin bootstrap and last-admin removal without granting the runtime role tenant-row updates.

Production role and credential provisioning remain operator-managed. Verify deployment with the restricted runtime role.

Migration 0027 adds tenant-scoped connector runs, batches and staged rows. Workers claim due jobs with FOR UPDATE SKIP LOCKED. Expired outbound runs require reconciliation and cannot be replayed as dead letters. Migration 0028 adds import receipts keyed by tenant and batch. Catalog products, the idempotency result, the batch status, the mapping receipt and audit records share one transaction. Apply both migrations and rerun scripts/postgres-grant-runtime.sql before testing with the runtime role. The integration harness mounts the review and import routes. The default profile remains SQLite.

Migration 0029 adds dashboard state, layout revisions and tenant module activation. Refresh the runtime grants and initialize the dashboard once per tenant with the installed module registry. Initial activation and state creation share a transaction. Packages discovered later start disabled. Use one PostgresDashboardRepository instance for both route dependencies so lifecycle and layout checks run on the connection holding the tenant state lock. The editor lists 20 revisions. Storage retains the newest 50 and any older published revision still in use. The integration harness exercises these API routes. The regular API still starts with SQLite.

The recall trace route uses existing ledger tables with a read-only repeatable-read transaction for each request. The cursor preserves PostgreSQL microseconds and is scoped to the tenant, target and visible warehouses. A new page starts a new transaction. Both warehouses must be visible for a transfer to appear. No additional migration or runtime grants are needed.

## Optional tenant provisioning

The default grants deny tenant creation. For deployments that need the provisioning routes, apply `scripts/postgres-enable-tenant-provisioning.sql` after the baseline grants and list trusted source tenants in `SQUIRREL_TENANT_PROVISIONER_IDS`. The optional grant permits inserts into five tenant columns for the runtime role. The API checks the source allowlist and rechecks the active administrator in the transaction. Reapplying the baseline removes the optional grant. The workflow worker needs only the baseline grants.

The provisioning transaction writes a source audit event, switches its transaction-local tenant scope, inserts a new tenant, then creates the first admin, dashboard state, module registry and target audit event. Duplicate IDs abort the entire operation. The integration harness verifies login and rollback under the runtime role. This requires an existing source tenant and administrator. The regular API startup still uses SQLite.

## Inventory projection reconciliation

The integration harness exposes the admin preview and confirmed rebuild through the same endpoint as SQLite. The PostgreSQL adapter uses repeatable read and reconstructs aggregate and lot balances from ledger movements, reservations and picks. A pick must link to the matching transfer. Missing historical movement links block repair. Each changed balance increments its version. The final verification, audit and outbox writes share the transaction. A concurrent write conflict returns HTTP 409. Run a fresh preview before trying again. This operation does not restore lost ledger data or replace backups.

## Local PostgreSQL Compose stack

Use this profile for a new, dedicated local installation. It runs PostgreSQL 16, a one-shot setup container, the API with the built web app and one worker. It uses its own Compose project and volume. The existing SQLite database is never imported. Use Node 24.13+ and Docker Compose v2 or newer. Run from the repository root.

```sh
node scripts/prepare-postgres-compose.mjs
docker compose --env-file .env.postgres -f compose.postgres.yaml build setup
docker compose --env-file .env.postgres -f compose.postgres.yaml up -d --no-build
docker compose --env-file .env.postgres -f compose.postgres.yaml ps -a
```

Generate credentials once. The helper uses exclusive creation and refuses to replace an existing file. Before first startup you may change the tenant ID, name and host port in `.env.postgres`. Shell exports override the file, so clear conflicting Squirrel variables first. Avoid running SQLite and PostgreSQL on the same host port. Keep both generated database passwords unchanged for the lifetime of the volume. Store an encrypted copy separately. The file is excluded from Git and the build context. It still triggers the release preflight by design. Use a clean checkout for release checks.

Setup must exit with code 0. Open http://127.0.0.1:3001 and enter the generated bootstrap token for the first admin. Verify that /api/v1/health reports postgres. Remove the bootstrap token from the file after setup and recreate the API with `docker compose --env-file .env.postgres -f compose.postgres.yaml up -d --no-deps --force-recreate api`. No database port is published. Only database and setup receive the owner password. The worker receives no bootstrap token. Administrators of the container engine can inspect environment values. Avoid publishing expanded Compose configuration or container inspection output.

Stop with `docker compose --env-file .env.postgres -f compose.postgres.yaml down`. This retains the database volume. Adding --volumes erases it. Before upgrades, back up the database, stop application writes and rebuild setup. The API and worker share its image. Each setup run applies migrations, refreshes baseline grants, disables optional tenant creation and inserts the initial tenant only if missing. A runtime credential mismatch stops setup without resetting passwords. This single-tenant stack does not enable provisioning additional tenants.

### Recovery evidence and limits

The disposable CI scenario uses a separate project, port 33197 and tenant compose-test. It provisions the UI and API, verifies bootstrap protection, signs in, posts two units and checks their pending inspection status. After recreating the containers on the same volume, it waits for worker delivery. `scripts/test-postgres-recovery.sh` uses pg_dump and pg_restore to restore a custom archive into a fresh database in the same disposable cluster. It checks account and receipt counts, stock totals and tenant visibility as the runtime role. The script requires a throwaway database and never targets a live installation.

On 2026-12-13 the local Podman test with Docker Compose also restored the same archive into a second PostgreSQL 16 cluster with a different system identifier. The test runs as the container's postgres OS user. It initializes a private socket-only cluster under a temporary directory, creates the missing runtime role with a fresh password, restores the archive in one transaction, revokes restored sessions and verifies delivered events. A connection using the wrong password fails. A new runtime connection sees the expected account, receipt and two stock units only in the test tenant. The role retains stock quantity updates without stock deletion, direct movement quantity edits or migration table reads. The Alpine image reported no usable system locales during initialization. Locale-sensitive sorting needs separate verification on the deployment target.

To repeat in the disposable CI project after the restart check, use the following command from the repository root in a POSIX shell. Start with a new test volume for every run. The same-cluster check creates a database named `squirrel_restore_check` that persists until the test volume is removed.

```sh
docker compose --env-file .env.postgres -p squirrel-pg-check -f compose.postgres.yaml \
  exec -T --user postgres -e SQUIRREL_TEST_COMPOSE_DISPOSABLE=true database \
  sh -s < scripts/test-postgres-recovery.sh
```

Require exit status zero and the final verification message beginning with `Fresh cluster, new credentials`. The new cluster is removed on exit. Only the test copy receives the session revocation. This exercise runs within one container and checks database connections directly.

### Application cutover drill

The Compose job in [CI](../.github/workflows/ci.yml) generates a temporary TOTP key before starting the source project. Its first application check runs `node --env-file=.env.postgres scripts/test-postgres-compose.mjs --cutover`. Run this only as part of the disposable test sequence on a fresh volume, with the job's tenant, port and test flag. It creates a synthetic account, enables MFA, stops the source worker and API, captures a custom-format dump and stops the source database. The source remains stopped until the subsequent restart check.

The drill creates a randomly named Compose project with its own network, volume, owner and runtime credentials. The [override](../scripts/compose.cutover.yaml) reuses the built application image. The test checks that PostgreSQL reports a different cluster identifier, restores the dump and runs the [full recovery procedure](encrypted-backups.md#replacing-a-lost-postgresql-cluster) in the copy before exposing the API on the original loopback port. It checks the following outcomes.

1. The pre-restore browser session is rejected. An unrelated encryption key prevents authenticator login.
2. With the original encryption key, a password alone still fails. A fresh authenticator code allows access to the original two units.
3. A receipt for three more units creates a pending event. Starting the replacement worker must change that event to delivered.
4. An incorrect target cluster and a reused generation are rejected. The recovered API refuses a count from the previous generation. Restored in-flight connector work and pending jobs and events are held for review.
5. A second account retains read access at one warehouse and edit access at another. A third warehouse stays hidden. An actual receipt must fail at the read-only warehouse and succeed at the editable one.

On 2026-12-13 the local Podman drill used [streamed encrypted backup](encrypted-backups.md#postgresql-custom-dumps) and a newly generated backup key distinct from the MFA key. It copied the encrypted file, removed the first archive and stopped the source database. With the source offline, opening with an unrelated key and opening a modified copy both failed without publishing a dump. The verified copy decrypted to a private temporary file passed directly to pg_restore. The file was removed after import. The target project, its volume and temporary keys are removed on exit.

The test supplies the original TOTP key from the test process. It covers a local application switch on one container engine. Off-host archive storage, independent key escrow and retrieval, a timed restore at production scale and an external CI run require separate evidence.

## PostgreSQL API startup

The local integration harness includes a [two-process stock contention test](postgres-stock-contention.md) with HTTP timings, tenant visibility and independent database reconciliation.

1. Use a dedicated Squirrel database. Apply migrations and runtime grants as described above.
2. In the migration owner's process environment, set `SQUIRREL_MIGRATOR_DATABASE_URL`, `SQUIRREL_TENANT_ID` and `SQUIRREL_TENANT_NAME`. Run `pnpm db:init:postgres`. This inserts the first tenant and leaves existing IDs unchanged. Use 1–80 letters or digits with optional dots, underscores or hyphens after the first character. The command reads exported variables only.
3. Start a separate runtime environment without `SQUIRREL_DB_PATH` or `SQUIRREL_MIGRATOR_DATABASE_URL`, including in the root .env. Set `SQUIRREL_DB_DRIVER=postgres`, the same tenant ID and `SQUIRREL_RUNTIME_DATABASE_URL` using the restricted squirrel_runtime login. For first-admin setup set a random `SQUIRREL_BOOTSTRAP_TOKEN` of 32–256 ASCII characters on the API. Remove the token after setup and restart.
4. Run `pnpm build` then `pnpm start`. Check `GET /api/v1/health` for `database=postgres`. Open the local UI and complete first-admin setup. Run one worker per tenant as described below, without the bootstrap token.

The API and worker check forced row security on 71 tables. The API initializes the default dashboard. Authenticated requests use the session tenant. The disposable process test covers first setup, login, receiving, trace totals, worker delivery and a second tenant. SQLite data is not automatically transferred. The default compose.yaml still uses SQLite. Production provisioning, backup and recovery drills and external CI evidence remain open.

## Standalone PostgreSQL worker

Apply migrations through 0029 and refresh the runtime grants. Provision an existing tenant and use a separate worker environment. Set `SQUIRREL_DB_DRIVER=postgres`, `SQUIRREL_TENANT_ID` and `SQUIRREL_RUNTIME_DATABASE_URL` with the squirrel_runtime login. Omit `SQUIRREL_DB_PATH` and `SQUIRREL_MIGRATOR_DATABASE_URL`. The start scripts load the working directory's .env if present. Keep the migration owner and SQLite demo settings out of that environment.

Run `pnpm worker --once` for one real polling cycle or `pnpm worker` for continuous processing. Each process services one tenant. Startup validates the connected role, forced row security on worker tables and tenant visibility before polling. A missing tenant, missing schema or conflicting configuration stops startup. The PostgreSQL worker cannot process the SQLite demo's events.

Only registered tenant and connector pairs are eligible for dispatch. The built-in registry starts empty. Expired leases are still recovered. Persistent vendor bindings and secret provisioning are pending.
