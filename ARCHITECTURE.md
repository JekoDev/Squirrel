# Squirrel System Architecture

**Status:** Architecture baseline, 2026-12-03  
**Owner:** LeafyPaw  
**Product:** Squirrel — *Small brain. Big warehouse.*

## 1. Architectural decisions

Squirrel starts as a **modular monolith** with strict package boundaries. One deployable API process, one PostgreSQL database, and separately supervised workers provide a simple local install and preserve transaction boundaries for stock operations. Modules are independently versioned and enabled per tenant, but are not independent network services in the first release. Split a component into a service only when measured scale, isolation, or deployment needs justify the operational cost.

The system has one authoritative server-side business core. A local server can run on a workstation or an on-premises host with no cloud dependency. Browser and handheld clients cache permitted read data and queue offline task evidence; they never become authoritative writers of stock balances. The UI, workflow engine, connector workers, and AI harness all invoke the same authorized application commands.

Recommended implementation baseline:

- TypeScript strict-mode monorepo managed by pnpm; shared contracts and domain packages have no browser or server runtime imports across boundaries.
- React + TypeScript responsive web/PWA for desktop and handheld UI; package the same PWA in Capacitor if native camera, scan, or managed-device distribution requires it. This avoids duplicating business workflows. Native support is an adapter, not a second source of business logic.
- Fastify HTTP API with an OpenAPI contract; JSON Schema validation at every external boundary. Keep the emitted API document within the toolchain-supported OpenAPI 3.2.1/3.1 subset and verify generated client parity.
- PostgreSQL is the target authoritative database for shared/server deployments. Use explicit SQL migrations and tenant-scoped transactions. Identity routes use an async, domain-specific `AuthRepository`; warehouse policy lookups use an async `WarehouseAccessRepository`; inventory projection, warehouse-scoped order/package reads, movement history plus movement/capacity report source rows, dashboard counts/totals and replenishment suggestions use an async `InventoryReadRepository`; stock receipt, PO receipt, transfer, cycle-count, order reservation, pick and shipment commands use an async `InventoryMutationRepository`; supplier and purchase-order reads/writes use an async `ProcurementRepository`; product/location catalog reads and writes use an async `CatalogRepository`; workflow definition management uses an async `WorkflowDefinitionRepository`; workflow runs, approval decisions, expiry transitions and notification reads use an async `WorkflowRuntimeRepository`; worker outbox and scheduled-job operations use an async `WorkflowQueueRepository`. Audit-producing repository operations use an async `AuditEventRepository`; its local `SqliteAuditEventRepository` writes the audit and outbox rows on the caller's existing connection, and callers await it before committing their business transaction. These async ports have local SQLite adapters; identity, warehouse access requests, catalog and Brain provider settings also have initial PostgreSQL adapters. Warehouse authorization and inventory read models currently use SQLite adapters only. The SQLite adapters execute synchronously through Node's `DatabaseSync`; the async contracts are migration seams, not evidence of non-blocking database I/O. Other API/database operations still use direct SQLite helpers or `.prepare()`/`.exec()` calls. There is not yet a general async storage port or complete PostgreSQL application integration. Catalog import callbacks still write connector staging through SQLite; the PostgreSQL catalog adapter rejects those callbacks until staging can join the same PostgreSQL transaction. Migrate one bounded context at a time and prove SQLite behavior remains intact. The local SQLite profile routes requests among tenants using tenant-bound sessions and can optionally provision new tenants from an operator-allowlisted admin account. It has no PostgreSQL row-level security or multi-writer semantics; do not claim production portability until real PostgreSQL concurrency and isolation suites pass.
- A separate worker process for durable jobs, connector execution, scheduled workflows, email/notification delivery, and report generation. Use a PostgreSQL-backed job/outbox table initially; add a broker only when measured throughput requires it.
- The default demo uses SQLite locally or via compose.yaml. The separate compose.postgres.yaml project runs PostgreSQL 16 and gates API startup on a successful one-shot migration, role and tenant setup. The worker starts after API health succeeds. The API and worker share the restricted runtime role. Deployment-specific hardening and cluster recovery remain open.

This favors reliable transactions and one-command operation over early microservices or a broad but unverified database-abstraction promise. **Server database dependency:** PostgreSQL is required for shared multi-user, production, multi-tenant, and horizontal-worker deployments. SQLite is a local demo/dev profile; it serves tenant-scoped accounts and has optional operator-allowlisted tenant provisioning. Docker is optional for that profile, but required only if users choose the bundled container path (a separately installed PostgreSQL server is also valid).

**Current implementation boundary:** `apps/api/src/auth.ts` still uses the SQLite composition root by default; `packages/db/src/auth-repository.ts` provides its adapter, and `packages/db/src/postgres-auth-repository.ts` implements the same async contract for PostgreSQL. That initial adapter keeps user/session changes, login throttling and auth audit/outbox writes in explicit transactions, resolves sessions through a transaction-local token-hash policy, and uses tenant-scoped advisory locks for first-admin bootstrap and last-admin removal. A second migration adds warehouse-access requests with forced tenant RLS, and `packages/db/src/postgres-warehouse-access-request-repository.ts` implements tenant-scoped request listing/creation/decisions with manager warehouse authority checks. Decision transactions hold the manager's edit-grant row with `FOR SHARE` so a concurrent revocation waits; grant changes, affected session revocation and audit/outbox writes share the transaction. Tenant Brain-provider settings now have a separate async SQLite/PostgreSQL repository; `0012_brain-provider-settings.sql` adds the forced-RLS table, and the runtime grant template allows only its settings operations. The migration loader/runner, `pg`-backed CLI and least-privilege runtime-grant template are present, and the standalone worker supports PostgreSQL. Local PostgreSQL integration tests exercise auth, inventory, fulfillment, procurement, connectors, workflows, dashboards and tenant provisioning under the restricted runtime role. The regular API selects the PostgreSQL service bundle through buildConfiguredServer. Production role provisioning remains open. Receipt, PO receipt, quality inspection/release, transfer, count, order reservation, pick and shipment routes use `apps/api/src/inventory-mutation-repository.ts`; new receipts atomically create a pending inspection, and pending stock is excluded from transfers and reservations. Supplier and PO reads/writes use `apps/api/src/procurement-repository.ts`; product/location catalog reads and writes use `apps/api/src/catalog-repository.ts`; workflow definition management uses `apps/api/src/workflow-definition-repository.ts`; workflow runs, approval decisions, expiry transitions and notification reads use `apps/api/src/workflow-runtime-repository.ts`; worker outbox and scheduled-job operations use `apps/api/src/workflow-queue-repository.ts`. Audit-producing repositories depend on the async `AuditEventRepository` port; their local SQLite adapter calls `appendAuditEvent` on the same connection and is awaited inside the caller transaction. The CLI selects one service bundle for all routes. SQLite maintenance commands remain separate. `packages/db/src/postgres-tenant-transaction.ts` defines the one-client, transaction-local tenant-context helpers. The transaction helpers do not authenticate tenant membership, and the GUC is defense-in-depth for trusted application queries, not a way to contain arbitrary SQL executed with the application role. RLS must be verified under a non-owner, non-superuser runtime role without `BYPASSRLS`; migration ownership is separate. See [ADR-018](DECISIONS.md), [ADR-019](DECISIONS.md), [ADR-020](DECISIONS.md), [ADR-021](DECISIONS.md), [ADR-022](DECISIONS.md), [ADR-023](DECISIONS.md), [ADR-024](DECISIONS.md), [ADR-025](DECISIONS.md), [ADR-026](DECISIONS.md) and [ADR-027](DECISIONS.md).

PostgreSQL auth, warehouse-request, catalog and Brain provider-settings transactions use `PostgresAuditEventWriter`, which receives the caller's existing client, inserts the audit and matching outbox event with one shared ID, and leaves commit/rollback to the repository. Fake-client tests verify the same-transaction write order and rollback path. These adapters are not PostgreSQL API wiring: the runtime still uses SQLite, and PostgreSQL inventory, procurement, connector and worker adapters remain incomplete.

Dashboard layout state and revision history use the async `DashboardLayoutRepository` contract with a local SQLite adapter. Draft save, publication, restore-as-draft, optimistic version checks, revision pruning and audit/outbox writes share the repository transaction. Layout writes check referenced module availability inside that transaction; module deactivation also rechecks saved-layout usage inside its lifecycle transaction, preventing concurrent changes from leaving a layout that depends on a disabled module. Picker eligibility and versioned task assignment use the async `InventoryMutationRepository`; tenant/warehouse checks, active picker grants, task updates and audit/outbox writes share one transaction. Brain warehouse-code filters resolve through `WarehouseAccessRepository`, which scopes exact code lookup to visible warehouses and does not distinguish an inaccessible code from an unknown code. These are SQLite migration seams only; there is no PostgreSQL adapter yet.

## 2. Component map

```mermaid
flowchart LR
  subgraph Clients
    Nest[ Squirrel Nest\nReact PWA / responsive grid ]
    Mobile[ Squirrel Mobile\nPWA + optional Capacitor ]
    Studio[ Squirrel Studio\nadmin and configuration ]
  end
  Nest --> API
  Mobile --> API
  Studio --> API
  subgraph Server[Self-hosted Squirrel]
    API[Core API\nAuth + policy + commands]
    Core[Core domain\nWMS, workflow, ledger]
    Brain[Brain\nlocal-model harness]
    Bridge[Bridge\nconnector adapters]
    Worker[Worker\njobs + outbox consumers]
    Modules[Module registry\ncontracts + safe runtimes]
    API --> Core
    API --> Brain
    API --> Modules
    Worker --> Core
    Worker --> Bridge
    Worker --> Modules
  end
  Core --> DB[(PostgreSQL)]
  Worker --> DB
  Brain -. configured local endpoint .-> Model[Ollama / llama.cpp / LM Studio]
  Bridge -. allowlisted egress .-> External[Optional ERP / carrier / devices]
  Mobile -. encrypted pending task evidence .-> Local[(IndexedDB)]
```

### Component responsibilities

| Component | Owns | Must not own |
|---|---|---|
| **Squirrel Core** | Tenant context, authorization, domain commands, transactions, migrations, event outbox, job scheduling, audit, configuration, backup/health interfaces | UI rendering, arbitrary plugin code, model inference |
| **Squirrel Nest** | Responsive page shell, saved grid renderer, keyboard/touch interactions, presentation state | Authorization decisions, stock math, direct database access |
| **Squirrel Brain** | Intent extraction, scoped tool discovery, plan proposal, schema validation, bounded tool loop, result verification and explanation | SQL/shell/filesystem access, role grants beyond actor, hidden autonomous posting |
| **Squirrel Bridge** | Import/export, connector configuration, mapping, bounded external I/O, retries and connector receipts | Domain invariants or direct writes around Core commands |
| **Squirrel Mobile** | Touch-first receiving, picking, counting, stock lookup, local queue, conflict display and sync | Claiming an offline stock change is committed |
| **Squirrel Modules** | Versioned declarative UI/logic/connector capabilities and dependency metadata | Unrestricted process privileges |
| **Squirrel Studio** | Dashboard, workflow, module, permission, theme, model and connector configuration with previews | Publishing an invalid definition or bypassing the Core API |

The inventory repository also owns putaway task creation and completion. A QC acceptance or accepted hold release creates the task in the same stock transaction. Task completion posts the movement, advances the task and writes audit/outbox state together. The local adapter's deterministic suggestions are deliberately limited to existing-SKU co-location, fewest distinct SKUs, storage-before-pick-face, and quarantine for expired lots; they do not model capacity or handling rules. See [ADR-028](DECISIONS.md#adr-028--track-and-suggest-managed-putaway-work).

## 3. Runtime and package boundaries

Use packages such as `core-domain`, `core-application`, `core-authz`, `core-db`, `core-api`, `module-contract`, `module-runtime`, `workflow-engine`, `brain-harness`, `provider-adapters`, `bridge-connectors`, `web-app`, and `mobile-shell`. Domain packages may depend on interfaces, not on Fastify, React, a particular model provider, or connector SDKs. The composition root supplies implementations.

The Core is a modular monolith, not a shared bag of tables. Domain modules expose commands and read models through application interfaces. Initial bounded contexts are:

1. Identity and tenancy.
2. Catalog and partners.
3. Inventory and warehouse structure.
4. Procurement and receiving.
5. Orders and fulfillment.
6. Workflow and notifications.
7. Reporting and financial export.
8. Module/configuration registry.

Modules communicate across bounded contexts through application commands, read-only query interfaces, and versioned domain events. They may share the same database transaction only through the Core unit-of-work API. No module writes another module's tables directly.

## 4. Data and transaction model

PostgreSQL stores tenant-owned rows with a non-null `tenant_id`. Every request establishes a verified tenant context; the database role used by the app is not a superuser and cannot bypass row-level security. Tenant-aware unique keys and foreign keys include `tenant_id`, and RLS policies are a second boundary behind application authorization. The SQLite profile runs with one seeded tenant and enforced application scope; it is not evidence that Postgres tenant isolation or production concurrency controls have passed. See [DATA_MODEL.md](DATA_MODEL.md) and [SECURITY.md](SECURITY.md).

### Stock invariants

- Stock movements are append-only ledger records. A correction is a new reversing or adjusting movement, never an edit to historical movement.
- A posted movement, its balance projection update, reservations affected, domain event, and audit record commit in one transaction.
- Accepted receipt quantities create putaway tasks with the quality disposition; task completion records movement and task progress atomically. Legacy accepted stock is backfilled only while it remains available at receiving.
- Quantities are exact `NUMERIC` values at the item's configured precision. Never use IEEE-754 floating point for inventory or money.
- Posting checks available stock and source/destination constraints inside the transaction. For competing changes, use row locks or a conditional balance update with a version/available-quantity predicate. A failed predicate returns a conflict; it must not silently go negative.
- Reservation and release commands are idempotent and reference an order/task and an idempotency key. A reservation is not a physical movement.
- FEFO/FIFO/LIFO is a deterministic allocation policy with explicit eligibility filters (status, expiry, warehouse, lot, owner, quality hold). The chosen policy and lots are recorded on the task/posting.
- Expiry is evaluated against an explicit warehouse business date and tenant time zone, not the database server's local clock.

Use short transactions. Never hold a database lock while waiting for a model, human, connector, printer, or network. A command that triggers external effects writes an outbox event in the same commit; workers deliver it at least once with an idempotency key and a recorded attempt/result. Consumers must tolerate duplicates. In SQLite demo mode, serialize write commands on the one local connection and use explicit transaction locking; do not run multiple worker processes against the same SQLite file.

### API conventions

- Prefix `/api/v1`; tenant is selected from authenticated membership, not trusted from a client-supplied tenant ID.
- Use explicit command endpoints for state transitions (`/receipts/{id}:post`, `/orders/{id}:allocate`) and normal resource endpoints for drafts and reads. Do not expose generic table mutation endpoints.
- Validate request, response, module and workflow payloads against versioned JSON Schemas. Reject unknown write fields by default.
- Require `Idempotency-Key` for retriable stock and external-side-effect commands. Return the original result for a duplicate key.
- Use entity versions/ETags for concurrent edits; `If-Match` mismatch returns `409 VERSION_CONFLICT` with a safe current version reference.
- Standard error object: `{ code, message, correlationId, retryable, details? }`. Do not return stack traces, SQL, tokens, or cross-tenant existence signals.
- Publish API capabilities in OpenAPI. Generate clients and API reference from the same contract; contract tests compare runtime behavior with the spec.
- Authenticate interactive clients with secure same-site HTTP-only cookies and CSRF defenses. Use scoped bearer credentials for service accounts and external integrations.

## 5. Events, jobs, and workflow execution

The Core writes durable events through a transactional outbox with fields `event_id`, `tenant_id`, `event_type`, `schema_version`, `aggregate_type`, `aggregate_id`, `occurred_at`, `correlation_id`, and a redacted payload. Events are immutable; schema evolution uses additive fields or a new version. They are for internal notification, integrations, and projections, not a replacement for direct consistency checks.

Job records include tenant, job type/version, payload schema, idempotency key, `available_at`, attempt count, lease expiry, status, and safe error code. Workers lease a bounded batch, execute, checkpoint, and retry with capped exponential backoff and jitter. Permanent failures go to a visible dead-letter queue. Operators can replay after inspecting impact; replay retains original correlation data and a new attempt ID.

Workflow definitions are validated data, not code. A fixed interpreter executes allowed triggers, conditions, branches, delays, and registered actions. No `eval`, user expression language with general code execution, or dynamic module import is allowed. Each execution has a definition version, immutable input snapshot, task history, deadlines, idempotency keys, cancellation state, and compensation records. Dry-run returns an explainable plan without side effects. External effects use outbox jobs; rollback is implemented as an explicit compensating action where domain semantics permit, never as a promise to rewind the database.

## 6. Offline and synchronization contract

“Offline” has three operational states and the UI must label them accurately:

1. **Internet unavailable, local server reachable:** normal operation continues; no cloud dependency is consulted.
2. **Local server unreachable, device has a network:** only cached reads and pre-issued task work are available; writes queue as unconfirmed evidence.
3. **No network:** the same device-local queue and cached data are available, subject to cache age and the user's previously granted scope.

The PWA uses IndexedDB for a bounded, tenant/user/device-scoped cache and an append-only operation queue. Encrypt queued payloads with WebCrypto where supported and clear them on logout, tenant switch, expiry, or remote session revocation when next online. Do not cache passwords, bearer secrets, or full customer records by default. Offline access can be disabled or narrowed by policy.

Each queued operation carries a client-generated operation ID, device ID, user/session subject, task ID, sequence, schema version, captured time, observed entity version, and evidence (e.g. scanned SKU/bin/quantity). Sync is idempotent. Server re-authenticates the user, checks current authorization and task state, validates evidence, then commits or returns a typed conflict. Client timestamps never determine stock order.

For safety, offline stock-affecting actions are **pending evidence**, not committed inventory. On reconnection the server revalidates the task/reservation, item/lot/bin eligibility, quantity, and concurrent activity. Accepted events post once; rejected events become a visible exception that requires a permitted user to resolve. A cycle count can be saved offline as an observation; variance posting requires server validation. Never merge inventory quantities by last-write-wins or additively combine stale absolute balances.

The Chrome warehouse tests simulate API disconnection against SQLite. They cover a lost receipt response after commit, replay with the original key, online inspection, queued putaway and a separate assigned serial pick. Physical scanner behavior remains unverified.

**Current local implementation** — A build-specific service worker installs a single integrity-checked set of public shell assets. It leaves API requests and mutations to the network. A waiting worker activates after the prior version releases its tabs. A separate tenant/user-scoped IndexedDB snapshot supports inventory reads and eligible cached tasks for up to eight hours. Queued actions include counts, assigned picks, purchase receipts and putaways. Counts retain the observed lot version and stable idempotency key. IndexedDB version 5 encrypts snapshot and queue payloads with AES-256-GCM. Each tenant/user scope has a non-exportable WebCrypto key stored in the same browser database. Every write generates a fresh 96-bit IV and authenticates the store, tenant, user, record ID and key generation. Scope and row identifiers remain readable. Same-origin scripts can still invoke the key. An atomic migration replaces legacy records after preparation. Failed migrations retain the previous plaintext for retry and disable protected storage. Logout and scope cleanup delete the key and records in one transaction. The session deadline is issued by the server and retained across reloads. A visible connected client checks the session every 30 seconds and on focus or reconnection. Transient network failures preserve the queue. An expired deadline or confirmed session rejection blocks offline restoration and schedules deletion of scoped data and keys. A stopped browser cannot execute cleanup until it runs again. Before voluntary logout, the client reads all scoped outboxes from IndexedDB. A single write transaction verifies the key generation and each surviving row ID and IV before deleting data. A new or rewritten row aborts the transaction. Multi-tab expiry and physical shared-device acceptance remain open.

## 7. AI boundary and human control

Brain is an optional harness around pluggable model adapters. It may use llama.cpp, Ollama, LM Studio, compatible local endpoints, on-device runtimes, or an explicitly configured external endpoint. Cloud providers are disabled by default. Provider adapters report capabilities (tool schema, constrained JSON, streaming, cancellation, context limits) rather than pretending all endpoints behave identically.

The model sees only the minimum context and small set of tools selected for the current authorized task. It returns a proposed structured plan. Brain validates output, resolves entities via scoped search tools, asks for missing facts, and submits each action through the same Core command and policy path as the UI. A separate executor checks the current actor, current resource state, canonical parameters, permission, risk tier, confirmation token, idempotency, and freshness. A model's tool call alone is never authorization.

Reads and reversible personal layout edits may proceed under the actor's current permission. Role changes, sensitive exports, workflow activation, external sends, stock postings, and financial side effects require an explicit preview and confirmation according to tenant policy; high-impact actions may require step-up auth or a second approver. Confirmation is bound to the exact canonical action, target version, actor, expiry, and nonce. The UI reports success only after the Core returns a committed result and a follow-up read verifies the resulting state.

No production path accepts model-generated code. Layouts, themes, reports, and workflow definitions are structured data validated by their own schemas. See [AI_HARNESS_SPEC.md](AI_HARNESS_SPEC.md).

## 8. Module and UI model

The module registry stores signed/verified manifest metadata, versions, dependencies, capability grants, migration requirements, and enablement state. Module definition data is validated and persisted per tenant. A layout is a versioned tree of pages, grid breakpoints, module instance IDs, configuration, data bindings, filters, and role/user audience. The renderer maps a closed set of component types to React components; a layout cannot name arbitrary JavaScript or HTML. Layout edits use draft, validate, preview, publish, and rollback transitions.

The current local slice implements a shared overview layout backed by immutable, tenant-scoped revisions and a per-tenant enablement registry for local declarative packages. The API validates module IDs, activation state, per-module config, grid bounds and overlap, requires expected versions on writes, records integrity hashes, blocks disabling a module used by the current dashboard or required by another enabled module, and restores an older revision by creating a new draft. Admin Studio uses keyboard-operable controls; mobile uses a stacked fallback. Separate audiences, module installation/signatures, module-owned migrations, and full version rollback remain future work.

Core modules use the same public contract as third-party modules. Declarative visual modules and bounded logic/workflow modules are the first plugin tier. Third-party executable extensions, if added, run out of process (or in a constrained WASM runtime) with explicit capabilities, CPU/memory/time limits, schema-validated RPC, and deny-by-default network access. Do not load arbitrary plugin packages in the API process.

Nest provides accessible keyboard and touch interaction, responsive grid breakpoints, undo/redo for draft changes, version history, and cross-module design tokens. Studio configures templates, permissions, workflow and module capabilities through Core APIs. See [MODULE_SPEC.md](MODULE_SPEC.md).

## 9. WMS bounded contexts

The initial product is a working WMS vertical, not a set of empty module tiles. Implement in this order:

1. Catalog, UOM conversion, partner, warehouse/location hierarchy, roles and demo seed data.
2. Immutable stock ledger, balance projection, reservations, transfer and adjustment posting, serial/lot/expiry traceability.
3. Purchase order → expected receipt → scan/quality hold/partial receipt → putaway task → posted stock.
4. Customer order → availability/allocation → pick task (FEFO where applicable) → pack/ship → shipment record.
5. Returns, backorders, count/cycle-count, replenishment rules, audit/reporting.
6. Configurable dashboards, deterministic workflow templates, and local AI as an optional control plane.

All steps remain manually available with AI disabled. Initial finance scope covers deterministic product prices, discounts, configurable tax metadata, purchase/sales document totals, valuation/report exports, and connector preparation. It does not claim statutory accounting, tax filing, or jurisdictional certification. Require a reviewed integration or certified accounting product for those claims.

Research confirms useful capability patterns: SAP EWM schedules replenishment separately from demand; Odoo models warehouse routes with push/pull rules and putaway policies; ERPNext ties batches, serials, expiry, stock ledger, and inspection gates to stock documents; OpenBoxes documents multi-site bins, lot/expiry traceability, cycle counts, FEFO, putaway, pick/pack/ship, imports, and access controls. Enterprise Manhattan and Blue Yonder describe dynamic work release, slotting, replenishment, task/robot orchestration, real-time resource balancing, labor, yard/load, and returns. These are patterns to prioritize, not a claim that Squirrel already matches their enterprise breadth.

## 10. Localization, observability, and operations

Store instants in UTC; retain tenant time zone and warehouse business date for operational cutoffs. Store money as exact decimal/minor units with currency code and currency precision. Store quantities in a base unit with declared scale and immutable conversion version on documents. UI labels and module metadata use locale keys; initial complete UI locales are English and German.

Provide structured logs with correlation/request/job/tenant IDs and actor IDs, but never credentials or raw sensitive prompts. Metrics include request latency/error, queue age, failed jobs, ledger posting conflicts, connector lag, sync conflict counts, and model latency/tool retries. Health endpoints distinguish liveness from readiness and never expose secrets. Audit logs are append-only, access-controlled, exportable, and covered by backup/retention policy.

Backup and restore must include database, module definitions, and configured encrypted secrets; document key custody and perform restore verification. Migrations are forward-only by default and have preflight, backup, rollback/restore guidance, and lock-time limits. Production defaults bind only to a configured interface, require initial admin setup, use non-default secrets, and expose no model or database port publicly.

## 11. Implementation gates and acceptance

Every phase leaves a runnable vertical slice and has an observable gate:

| Phase | Acceptance gate |
|---|---|
| Foundation | One documented command starts API, worker, PostgreSQL and demo UI; health/readiness and migrations work; EN/DE shell renders. |
| Auth and tenancy | Seeded users have explicit roles; cross-tenant object IDs cannot be read or changed through API, jobs, exports, or tool calls. |
| Ledger | Two concurrent reservations/postings against the same available stock cannot overdraw; reversal is append-only; idempotent retry posts once. |
| Receiving | PO receipt supports partial quantities and lot/expiry; QC splits accepted/held/rejected stock and keeps pending or quarantined stock unavailable. Accepted quantities create managed putaway tasks with deterministic destination suggestions and partial completion. Basic product-volume-based leaf capacity in cm³ informs movement checks and suggestions; advanced slotting, serials and discrepancy handling remain open. |
| Fulfillment | Allocation and FEFO picks honor available quantity and exclusions; pack/ship records reference actual picks; cancellation has a safe compensating path. |
| Modules/Nest | Invalid manifests/layouts are rejected; valid module config renders from JSON at responsive breakpoints; rollback restores a prior valid version. |
| Workflows/Bridge | Dry-run has zero side effects; duplicate jobs/import rows are idempotent; connector failure is visible and retryable. |
| Brain | With no model configured, system remains fully usable. With local mock/model, denied tools never execute, schema-invalid outputs are rejected, and success requires a verified Core result. |
| Offline | Replaying the same queue twice creates one accepted posting; stale/unauthorized tasks are conflicts, not silent merges; user can resolve exceptions. |
| Release hardening | Backup restore, dependency/security scans, API/permission/tenant tests, keyboard/touch flows, and deployment docs pass; external integration status is explicit. |

For developer/demo acceptance, provide a second no-Docker command that starts the UI/API against a persistent local SQLite file (Node built-in `node:sqlite` or a pinned embedded driver), seeds one clearly labeled demo tenant, and supports the catalog → receiving → putaway → picking → shipment vertical. This proves a convenient local path only. Production/multi-tenant acceptance still requires the PostgreSQL gates above, including RLS and concurrent posting tests. Node's built-in `node:sqlite` is marked experimental for current Node 24 docs; if used, isolate the adapter and pin/test the minimum Node runtime, or use a maintained embedded driver instead. [Node v24 SQLite API](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html).

Do not declare a phase complete based on a UI-only demo. Required tests and manual evidence are recorded in `PROGRESS.md` and `TEST_PLAN.md`.

## 12. Sources informing this baseline

- [SAP EWM — Executing a Replenishment](https://help.sap.com/docs/SAP_EXTENDED_WAREHOUSE_MANAGEMENT/3d97bec9bf1649099384bb8167df3cf2/92cecb53ad377114e10000000a174cb4.html?locale=en-US&state=PRODUCTION&version=LATEST)
- [Odoo 18 — Putaway rules](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory/shipping_receiving/daily_operations/putaway.html) and [routes and push/pull rules](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory/warehouses_storage/inventory_management/use_routes.html)
- [ERPNext — Batch](https://docs.frappe.io/erpnext/batch), [Stock Inspection](https://docs.frappe.io/erpnext/stock-inspection), and [Stock Reconciliation](https://docs.frappe.io/erpnext/stock-reconciliation)
- [OpenBoxes — Main features](https://docs.openboxes.com/en/latest/about/features/)
- [Manhattan — Warehouse Management](https://www.manh.com/solutions/supply-chain-management-software/warehouse-management)
- [Blue Yonder — Cognitive Solutions for Execution, 2026.2](https://blueyonder.com/release-announcements/2026-2-release/cognitive-solutions-for-execution)
- [OpenAPI Specification 3.2.1](https://spec.openapis.org/oas/v3.2)
- [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html)
- [llama.cpp server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- [FunctionGemma model card](https://gemma.ai/models/functiongemma/model-card/) and [Gemma terms](https://ai.google.dev/gemma/terms)
- [Qwen3.5-0.8B model card](https://huggingface.co/Qwen/Qwen3.5-0.8B)
