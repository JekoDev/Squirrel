# Concurrent stock reservation test

The [process harness](../tests/helpers/postgres-api-process.mjs) starts two separate Node API processes against a disposable PostgreSQL primary. Both use the restricted runtime role. The [stock test](../tests/helpers/postgres-stock-contention.mjs) uses loopback HTTP for business commands and a separate database connection for reconciliation.

## Reproduce

Use the locked workspace dependencies, Node 24 and PostgreSQL 16. Make `initdb` and `pg_ctl` available on PATH or set `SQUIRREL_TEST_PG_BIN` to their directory. Run as a non-root user from the project root.

```sh
node scripts/test-postgres-local.mjs
```

Each invocation uses a fresh database and ephemeral ports. The same test runs as part of the PostgreSQL integration suite in CI. Search the output for `Stock contention` and confirm the enclosing integration test passed. The test accepts no external application URL.

## Workload

1. Receive four lots of four units for each of two new products. Submit each receipt twice with the same idempotency key on different processes. Both responses must agree and exactly one must be a replay.
2. Accept all eight inspections and put away the stock. Verify 16 units per product, four units per stored lot and zero reservations.
3. Submit 32 distinct orders in waves of 12, 12 and 8. Each requests one unit of each product. The two processes see opposite line orders. The second wave competes for the final four units. Require 16 successful orders and 16 explicit insufficient-stock conflicts.
4. Verify full reservation in aggregate balances, individual lots and active reservation rows. Replay each accepted request on the other process. A separate tenant must see no orders on either process.
5. Submit each cancellation twice across the processes with the same key. Require one replay per pair. Repeat the original creation requests after cancellation, then change their payloads without changing keys. The first requests must return their original acknowledgments. The changed commands must fail with key conflicts.
6. Reconcile again. Both products must have all 16 units and no reservations. The database must contain exactly 16 customer records for the test, 16 cancelled orders, 32 released reservations, 32 order idempotency records and 32 matching order audit/outbox pairs.

Each latency sample spans the HTTP request through JSON decoding. Percentiles use nearest rank. Creation includes expected stock conflicts. Cancellation includes replays. Other measured stages use waves of up to eight requests. Setup, reconciliation and teardown are excluded. There is a 15-second request timeout. Timings are diagnostic and vary with the host. A failed invariant fails the test regardless of latency.

## Local measurements on 2026-12-13

Three consecutive fresh-cluster runs passed on Windows x64, Intel Core i7-14700K, 16 available logical processors, Node 24.13.1 and PostgreSQL 16.16. Both API processes, test runner and database shared the same host. Each cell gives p50 / p95 / maximum in milliseconds.

| Phase | Samples per run | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: | ---: |
| Create | 32 | 60.9 / 326.2 / 365.5 | 67.5 / 337.5 / 370.9 | 68.8 / 343.5 / 383.3 |
| Replay | 16 | 10.2 / 10.9 / 10.9 | 13.7 / 18.3 / 18.3 | 12.5 / 13.8 / 13.8 |
| Cancel | 32 | 26.5 / 71.4 / 72.8 | 24.5 / 77.0 / 78.7 | 30.3 / 85.4 / 86.7 |
| Replay after cancellation | 16 | 11.7 / 13.6 / 13.6 | 11.1 / 13.1 / 13.1 | 11.6 / 17.2 / 17.2 |
| Changed payload with same key | 16 | 9.2 / 10.2 / 10.2 | 8.4 / 12.4 / 12.4 | 9.2 / 109.2 / 109.2 |

With 16 observations the nearest-rank p95 equals the maximum. The third run had a slower key conflict. This short test does not measure sustained throughput, geographically distributed clients, failover or deployment-specific service levels.

## Process crashes

The local PostgreSQL 16.16 integration run on 2026-12-13 also passed three process termination cases in a disposable database.

- Before commit, a table lock held the final idempotency insert while the transaction had already reached the outbox. Killing the API left no partial receipt.
- After commit, a test hook paused the HTTP 201 response. Killing the API lost the response. In both API cases two simultaneous retries through the surviving process left exactly one receipt per test lot. A changed quantity with the same key returned HTTP 409.
- After a workflow notification was stored, the worker was killed before acknowledging delivery. Once the three-second lease expired, two fresh workers recovered both events. Each finished on its second attempt with one notification. The original notification ID was preserved.

The database stayed online. This covers local process recovery only. External message delivery, host loss and sustained load need separate tests.
