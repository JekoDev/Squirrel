#!/bin/sh
# Run only in the database container of the disposable Compose test project.
set -eu
test "${SQUIRREL_TEST_COMPOSE_DISPOSABLE:-}" = true
test "$(id -un)" = postgres
umask 077
export PGUSER=squirrel_owner
unset PGHOST PGPORT PGSERVICE PGPASSWORD
query() { psql -X -v ON_ERROR_STOP=1 -At -d "$1" -c "$2"; }
test "$(query squirrel "SELECT count(*) FROM tenants WHERE id='compose-test'")" = 1
attempt=0
until [ "$(query squirrel "SELECT count(*) > 0 AND bool_and(status='delivered') FROM event_outbox WHERE tenant_id='compose-test'")" = t ]; do
  attempt=$((attempt+1))
  test "$attempt" -lt 30
  sleep 1
done
work=$(mktemp -d /tmp/squirrel-restore.XXXXXXXX)
archive="$work/backup.dump"
cleanup() {
  if [ -f "$work/data/postmaster.pid" ]; then
    pg_ctl -D "$work/data" -m fast -w stop || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
source_id=$(query squirrel "SELECT system_identifier FROM pg_control_system()")
pg_dump --format=custom --file="$archive" squirrel
createdb -T template0 squirrel_restore_check
pg_restore --exit-on-error --single-transaction --dbname=squirrel_restore_check "$archive"
for db in squirrel squirrel_restore_check; do
  test "$(query "$db" "SELECT count(*) FROM inventory_movements WHERE tenant_id='compose-test' AND kind='receipt' AND quantity_milli=2000")" = 1
  test "$(query "$db" "SELECT count(*) FROM user_accounts WHERE tenant_id='compose-test'")" = 1
  query "$db" "BEGIN; SET LOCAL ROLE squirrel_runtime;
    SET LOCAL app.tenant_id='compose-test';
    SELECT 1 / CASE WHEN sum(on_hand_milli)=2000 AND bool_and(tenant_id='compose-test') THEN 1 ELSE 0 END FROM stock_balances;
    SET LOCAL app.tenant_id='absent-test';
    SELECT 1 / CASE WHEN count(*)=0 THEN 1 ELSE 0 END FROM stock_balances; ROLLBACK;" >/dev/null
done
echo "Worker delivery, restored receipt, account, stock and tenant visibility verified."

# Simulate losing the entire cluster. The second postmaster has no network
# listener and only the owner of the private directory can reach its socket.
secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
PGPASSWORD=$(secret)
runtime_secret=$(secret)
test "${#PGPASSWORD}" = 64
test "${#runtime_secret}" = 64
test "$PGPASSWORD" != "$runtime_secret"
export PGPASSWORD
printf '%s\n' "$PGPASSWORD" > "$work/owner"
initdb -D "$work/data" -U squirrel_owner --pwfile="$work/owner" --auth=scram-sha-256 -E UTF8 >/dev/null
rm "$work/owner"
export PGHOST="$work" PGPORT=55432
pg_ctl -D "$work/data" -l "$work/log" -o "-c listen_addresses='' -k $work -p $PGPORT" -w start
test "$(query postgres "SELECT system_identifier FROM pg_control_system()")" != "$source_id"
test "$(query postgres "SELECT count(*) FROM pg_roles WHERE rolname='squirrel_runtime'")" = 0
RUNTIME_SECRET="$runtime_secret" psql -X -v ON_ERROR_STOP=1 -d postgres <<'SQL'
\getenv runtime_secret RUNTIME_SECRET
CREATE ROLE squirrel_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_secret';
SQL
createdb -T template0 squirrel
pg_restore --exit-on-error --single-transaction --dbname=squirrel "$archive"
test "$(query squirrel "SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL")" -gt 0
query squirrel "UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL" >/dev/null
test "$(query squirrel "SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL")" = 0
test "$(query squirrel "SELECT count(*) > 0 AND bool_and(status='delivered') FROM event_outbox WHERE tenant_id='compose-test'")" = t
export PGUSER=squirrel_runtime
if query squirrel 'SELECT 1' >/dev/null 2>&1; then
  echo 'Unexpected password accepted by recovered cluster' >&2
  exit 1
fi
export PGPASSWORD="$runtime_secret"
test "$(query squirrel "SELECT current_user")" = squirrel_runtime
test "$(query squirrel "SELECT count(*) FROM stock_balances")" = 0
query squirrel "BEGIN;
  SET LOCAL app.tenant_id='compose-test';
  SELECT 1 / CASE WHEN count(*)=1 THEN 1 ELSE 0 END FROM user_accounts;
  SELECT 1 / CASE WHEN count(*)=1 THEN 1 ELSE 0 END FROM inventory_movements WHERE kind='receipt' AND quantity_milli=2000;
  SELECT 1 / CASE WHEN sum(on_hand_milli)=2000 THEN 1 ELSE 0 END FROM stock_balances;
  SET LOCAL app.tenant_id='absent-test';
  SELECT 1 / CASE WHEN count(*)=0 THEN 1 ELSE 0 END FROM stock_balances;
  ROLLBACK;" >/dev/null
test "$(query squirrel "SELECT has_column_privilege(current_user,'stock_balances','on_hand_milli','UPDATE')
  AND NOT has_table_privilege(current_user,'stock_balances','DELETE')
  AND NOT has_table_privilege(current_user,'squirrel_schema_migrations','SELECT')
  AND NOT has_column_privilege(current_user,'inventory_movements','quantity_milli','UPDATE')")" = t
echo "Fresh cluster, new credentials, session revocation, restored grants, events, stock and tenant isolation verified."
exit 0
