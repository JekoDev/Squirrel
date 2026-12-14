# Architecture decisions

Status terms: **Accepted** means the decision guides implementation; **Pending** requires product or evidence review before a release claim. This is an engineering record, not a license or compliance approval.

## ADR-047 — Gate local tenant provisioning behind an operator allowlist

**Status:** Accepted for local SQLite demo and evaluation only.  
**Decision:** Add optional tenant creation to the admin area only for source tenant IDs explicitly listed in `SQUIRREL_TENANT_PROVISIONER_IDS`. Leave the setting empty by default. Create the tenant, first admin, module activation state, dashboard state and source/new-tenant audit/outbox records in one SQLite transaction.  
**Reason:** A local setup needs a usable path to create a workspace, while public bootstrap for a new tenant would let an unauthenticated caller claim its first administrator. A server-owned source-tenant allowlist and atomic first-admin insert close that gap in the demo profile.  
**Scope:** This supersedes ADR-046 only on whether the app can create tenants. Tenant routing remains application-enforced SQLite demo behavior; this does not add PostgreSQL RLS, memberships, production multi-tenant deployment or a production provisioning ceremony.

## ADR-048 — Validate local API Host and browser Origin

**Status:** Accepted for local SQLite demo and evaluation only.  
**Decision:** Check Host on every API request against loopback hostnames by default; deployments that need custom hostnames must list them in `SQUIRREL_ALLOWED_HOSTS`. When a request carries Origin, require its scheme and authority to match the actual request or an exact `SQUIRREL_ALLOWED_ORIGINS` entry. Do not trust forwarded host/protocol headers, and do not treat this setting as CORS configuration.  
**Reason:** Restrict unexpected DNS-rebinding Host values and reject cross-origin browser requests at the API boundary while keeping the local default narrow and explicit.  
**Scope:** This complements session cookies, CSRF and localhost binding in the demo; it is not a reverse-proxy trust configuration, a CORS policy or a security audit. Production deployment still needs explicit proxy/network controls and the full release security review.

## ADR-046 — Route local requests by tenant-bound sessions

**Status:** Accepted for local SQLite demo and evaluation only.  
**Decision:** Resolve a request's tenant from its authenticated session. The sign-in flow may select a tenant ID that already exists in the local database; bootstrap, login, account reads, WMS operations, layouts and route audits remain scoped to that tenant. `SQUIRREL_TENANT_ID` chooses the default target for first-run auth and does not bind authenticated requests to the process. The app does not create or provision tenants.  
**Reason:** A single local API process should be able to exercise tenant isolation without requiring one process per tenant, while keeping tenant context attached to the authenticated identity.  
**Scope:** This supersedes the original single-tenant-only restriction for local SQLite evaluation of pre-provisioned tenants. It uses application-level scoping, has no RLS, tenant membership directory or provisioning workflow, and is not production multi-tenant evidence. PostgreSQL RLS and live isolation/concurrency tests remain required for production.

## ADR-045 — Support atomic inter-warehouse stock movement

**Status:** Accepted for the local SQLite WMS profile.  
**Decision:** Allow a tenant-scoped manual transfer across warehouses as one atomic transfer operation, recording one append-only ledger movement per allocated lot. The source must be an active storage or pick-face leaf and the destination an active storage or pick-face leaf; accepted receiving stock must first be put away in its source warehouse. The API checks edit access to both endpoints, requires exact source and destination location scans, allocates only unreserved, quality-accepted and non-expired stock using FEFO, preserves lot identity, and enforces destination capacity. All lot movements, idempotency state and the audit/outbox event commit together. Results and movement history identify both warehouse codes. Same-warehouse receiving-to-storage putaway compatibility remains available.  
**Reason:** Operators need a safe way to rebalance usable inventory between facilities without changing tenant ownership, losing lot traceability, bypassing location scans or creating stock at either endpoint without authorization.  
**Scope:** This is a one-step SQLite posting, not a transfer-order lifecycle. It has no in-transit balance, dispatch/receipt handoff, second-user receipt, carrier integration, cross-tenant transfer, PostgreSQL transaction or production concurrency evidence. Warehouse-specific order, procurement, quality and putaway workflows remain scoped to their assigned warehouse.

## ADR-043 — Enforce per-account warehouse view/edit grants

**Status:** Accepted for the local SQLite WMS profile.  
**Decision:** Keep built-in roles as the action-capability layer and add tenant-bound grants per user and warehouse. `view` permits scoped reads; `edit` includes reads and permits mutations only when the affected warehouse is in scope. Admins retain full warehouse access. Existing accounts are backfilled to preserve their prior local reach; new non-admin accounts receive no grants until an admin assigns them. Grant changes share the account audit transaction and revoke non-admin sessions.  
**Reason:** A role such as operator or warehouse manager alone cannot express that a person may work in warehouse A but must not see or alter warehouse B. Filtering lists and checking each mutation at the API boundary gives the same rule to the UI and direct clients.  
**Scope:** Implemented for warehouse-scoped local WMS reads and writes, including dashboard/Brain inventory results, movements, orders, locations, purchasing, QC and putaway. Tenant-wide product and supplier edits require edit access to every warehouse. This is not a general resource-policy framework, PostgreSQL RLS, or multi-tenant isolation evidence. The local request and leader-approval workflow is covered by ADR-044; it remains a SQLite slice rather than a general policy engine. API tests cover assigned/unassigned reads and edit denial for both an unassigned and a view-only warehouse.

## ADR-044 — Let employees request warehouse access

**Status:** Accepted for the local SQLite WMS profile.  
**Decision:** Users without sufficient access may request view or edit access for a warehouse; a user with view may request an edit upgrade. Admins may review all requests. A warehouse_manager may review only requests for warehouses where that account has an edit grant. Requesters cannot decide their own requests, only one pending request per account/warehouse is allowed, and a denial requires a reason. Approval changes the grant and revokes existing sessions in the same transaction as the decision audit/outbox event.  
**Reason:** Employees can ask for access without relying on informal messages, while the existing warehouse boundary determines who may approve the request. Recording the decision and the grant atomically keeps the request history consistent with effective access.  
**Scope:** The local UI exposes only warehouse ID, code and name for choosing a request target. This does not add a general policy engine, delegated leader assignments independent of warehouse edit access, notifications, expiry, PostgreSQL persistence/RLS or multi-tenant evidence. API tests cover scope filtering, approval, denial, duplicate requests, session revocation and denial reasons.

## ADR-001 — Start with a modular monolith

**Status:** Accepted.  
**Decision:** One API deployment and PostgreSQL database with explicit bounded-context/package ownership; durable background work runs through a worker. Modules are independently versioned/configured but not separate network services in the first product.  
**Reason:** One local installation, fewer operational parts, and atomic stock operations matter before independent service scaling. Split processes only where measured isolation or scale requires it.  
**Review trigger:** Per-module throughput, reliability or deployment constraints demonstrate a need to split.

## ADR-002 — PostgreSQL is authoritative for production; SQLite is a restricted demo profile

**Status:** Accepted with a release caveat.  
**Decision:** Production multi-tenant operation uses PostgreSQL, non-bypass application roles, tenant-aware constraints and row-level security. A no-Docker local demo may use a persistent SQLite profile to make the first vertical slice runnable on machines without a database service. The initial local profile was single-tenant; ADR-046 allows app-level routing among pre-provisioned tenants for evaluation, but this remains neither production nor multi-tenant acceptance evidence.  
**Reason:** The current development host has Node 24.13 and no Docker/SQLite CLI. `node:sqlite` exists but is still experimental in Node 24; if selected it stays isolated behind a DB interface, pinned and exercised on supported runtimes. Otherwise use a maintained embedded driver. PostgreSQL lock/isolation, tenant RLS and schema parity remain required for production.  
**Risk:** Two database engines increase migration and behavior drift. Do not claim portability until differential/concurrency/security tests pass. No production feature may silently depend on SQLite semantics.  
**Source:** [Node.js v24.13 SQLite API](https://nodejs.org/download/release/v24.13.0/docs/api/sqlite.html), [SQLite isolation](https://sqlite.org/isolation.html).

## ADR-003 — TypeScript monorepo; React PWA; Fastify API

**Status:** Accepted as the implementation baseline; verify against install/build before locking major versions.  
**Decision:** Use strict TypeScript for shared module/API/domain contracts and UI, React for the responsive PWA, Fastify for the HTTP API, explicit schema/migration packages and pnpm for workspace tooling. Capacitor is an optional shell only if native distribution or hardware access needs it.  
**Reason:** One primary language reduces duplicated validation/domain types; React/PWA meets desktop and handheld workflows while preserving a later native wrapper path. Keep framework imports outside domain packages.  
**Review trigger:** Dependency support, supported Node versions, generated OpenAPI/client compatibility or a concrete hardware requirement.

## ADR-004 — The movement ledger is inventory truth

**Status:** Accepted.  
**Decision:** Posted movements are append-only. A command atomically writes movements, reservations/balance projection changes, audit and outbox event. Corrections use reversal/adjustment records; available quantity is computed/guarded server-side using exact quantities and current transaction state.  
**Reason:** Traceability, concurrency safety, reconciliation and offline replay need one auditable source of truth.

## ADR-005 — AI proposes structured actions; Core authorizes and executes

**Status:** Accepted.  
**Decision:** The optional Brain emits schema-validated plans over a small, actor-filtered tool set. Every action is re-authorized by Core at execution. Risky actions use exact-action confirmation; only a committed receipt followed by a verified read can be reported as successful. No model-generated application code or unrestricted SQL/shell/filesystem access is permitted.  
**Reason:** Business behavior must remain deterministic, inspectable and manually available when no model is configured.

## ADR-006 — Offline stock activity is evidence until the server accepts it

**Status:** Accepted.  
**Decision:** PWA can cache bounded permitted reads and collect task-bound evidence offline. It cannot publish a stock balance mutation as committed. On reconnect, the server rechecks actor, permission, task freshness, idempotency, lot/location state and availability. Conflicts are visible and explicitly resolved.  
**Reason:** Last-write-wins/additive merging can silently create or lose stock.

**Current scope note:** The local PWA implements only an inventory cache and a cycle-count observation queue. A count is not treated as a committed balance change, carries its expected lot version and still passes through server authorization and review. It does not establish a general task-capability or multi-device sync protocol.

## ADR-007 — Version module contracts and treat third-party extensions as untrusted

**Status:** Accepted.  
**Decision:** Modules declare semver, JSON Schemas, permissions, actions, events, UI renderer keys, dependencies, localization and AI-tool metadata. The first SDK tier is declarative. Executable third-party extensions are deferred until an out-of-process/WASM sandbox and its Linux/Windows security evidence exist.

## ADR-008 — Local models are optional; model claims require measurement

**Status:** Accepted.  
**Decision:** Default provider is none. Support tested local adapters first; optional cloud providers require explicit enablement and data policy. Publish no accuracy or resource claim until a versioned bilingual evaluation suite runs against pinned model/runtime/hardware.  
**Reason:** Current provider protocol support and tiny-model performance vary by runtime and chat template. Gemma 4 E2B is a larger reference (official Ollama artifact 7.2 GB); the under-1-GB aim remains a measured target. FunctionGemma 270M is a specialization candidate, not assumed to be a capable general planner.  
**Sources:** [Gemma 4 Ollama guide](https://gemma.ai/deployment/ollama/), [FunctionGemma card](https://gemma.ai/models/functiongemma/model-card/), [llama.cpp function calling](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md).

## ADR-009 — OpenAPI is generated from tested contracts, not assumed runtime support

**Status:** Accepted.  
**Decision:** Document the API with OpenAPI 3.2.1 when the generator/client toolchain supports it; until then publish the compatible subset/version generated and validated by the pinned toolchain. JSON Schema validation at runtime remains mandatory.  
**Source:** [OpenAPI 3.2.1](https://spec.openapis.org/oas/v3.2).

## ADR-010 — MIT License

**Accepted on 2026-12-15.** LeafyPaw selected the [MIT License](LICENSE) for Squirrel. Keep third-party and model notices separate and audit dependencies before release.

## ADR-011 — External integration and benchmark status is evidence-based

**Status:** Accepted.  
**Decision:** A connector is marked contract-only, mock-tested, sandbox-tested or production-system-tested against a named product/version. AI benchmark results only represent runs actually completed with reproducible artifacts and hardware information.

## Architecture review checklist

- [x] Deterministic stock posting and immutable audit trail are central.
- [x] Manual operation remains available when AI is disabled.
- [x] UI, jobs, sync, connectors and AI share authorization and domain command paths.
- [x] Offline conflicts are explicit; no silent stock merge.
- [x] Production multi-tenant deployment uses PostgreSQL isolation controls.
- [x] Local no-Docker demo mode is explicitly limited and documented.
- [x] Plugin execution, external egress and model prompts are treated as trust boundaries.
- [x] Financial/tax certification and untested connectors are not claimed.
- [x] Validate the pinned TypeScript/React/Fastify baseline with a runnable local WMS slice.
- [ ] Replace or formally contain experimental node:sqlite before supporting production use.
- [ ] Validate production RLS, backup/restore and concurrency behavior with PostgreSQL CI.
- [x] Record LeafyPaw's selection of the MIT License.

## ADR-012 — Keep the first authentication implementation local-demo scoped

**Status:** Accepted for the local demo only.  
**Decision:** Use Node's built-in scrypt with a per-password random salt, opaque random session tokens stored as hashes, a 12-hour absolute session, CSRF headers, and a small fixed server-enforced role map. Bootstrap the first admin only while the tenant has no users, with that check inside the account-creation transaction. Persist login failure windows in SQLite for both account-plus-network and network scopes; store only SHA-256 key hashes and cap each window at five failures in 15 minutes.  
**Reason:** The runnable demo needs a no-cloud, no-added-dependency sign-in path while retaining useful server-side access boundaries. This does not replace the production identity design: PostgreSQL membership/RLS, distributed production throttling, a reviewed production password-hashing choice, MFA/recovery, stronger deployment enrollment, and resource-level policy remain release work.  
**Review trigger:** Before any deployment beyond the single-user-controlled local demo or before adding tenant, invitation, password-reset or external identity flows.

## ADR-013 — Dashboard layouts are versioned structured data

**Status:** Accepted for the local Studio slice.  
**Decision:** A shared overview layout contains only installed visual module IDs, schema-valid config and non-overlapping desktop/tablet/mobile placements on 12/8/4-column grids. Admin writes include the version they edited; stale writes fail with a conflict. Saves create immutable draft revisions; publication creates a separate immutable published revision, and restore copies a prior published layout into a new draft. The server verifies the stored content hash before rendering or restoring. The local editor uses buttons for movement and resizing so keyboard input works without drag-and-drop.  
**Reason:** Layouts must stay reviewable, recoverable and safe to render. Treating them as structured data keeps the closed renderer boundary and avoids loading arbitrary code.  
**Scope:** This does not yet include per-user/role audiences, multiple pages, drag-and-drop, undo/redo, themes or production multi-tenant/RLS evidence.

## ADR-014 — Preserve catalog identity and protect locations that hold stock

**Status:** Accepted for local catalog management.  
**Decision:** Product SKU and unit of measure, and location code and kind, are immutable after creation. Product names, categories, reorder points, safety stock, location names and active states use optimistic versions. Every write is transactional and audited. A product or location with on-hand stock cannot be deactivated; at least one active receiving and shipping location must remain. Admins and warehouse managers may manage catalog records; operators and viewers remain read-only.  
**Reason:** Inventory and movement history depend on stable identifiers, quantity semantics and usable operational locations. Optimistic versions expose concurrent edits instead of silently overwriting them.  
**Scope:** This local slice has no variants, UOM conversions, hierarchical locations, capacity constraints or production tenant/RLS controls.

## ADR-015 — Couple audit events to writes through a transactional outbox

**Status:** Accepted for the SQLite demo profile.  
**Decision:** API audit writes create one tenant-scoped outbox event with the same stable ID. The audit and event insert run inside a savepoint and the caller's business transaction. Delivery state is mutable but event content is not. Workers claim due events through expiring leases; only the active lease owner can acknowledge or retry. Retries are bounded and exhausted events become dead-lettered. Pre-outbox audit history is marked skipped during migration so it is never replayed as new workflow input.  
**Reason:** Future workflows and jobs need a durable event only when the originating business transaction commits. Lease-based delivery supports process recovery while requiring consumers to be idempotent.  
**Scope:** This is a local SQLite producer/queue primitive with a separate local workflow consumer and admin-only dead-letter inspection/replay API and UI, not a PostgreSQL adapter or production job service. Replay resets delivery attempts and writes its reason and prior failure state to an audit event atomically. It does not yet capture full before/after snapshots, device/network details, or whether the action came from a person, AI or workflow; those remain in the TimeMachine idea.

## ADR-016 — Keep the first workflow engine deterministic and data-only

**Decision:** Workflow definitions are versioned structured data interpreted by the domain package. The first step set is condition, human approval and persisted in-app notification. Conditions use typed operators over an explicit event-field allowlist; arbitrary code, SQL, shell, network actions and model execution are not part of the DSL. The API owns definition versioning, dry-run and role checks; a separately started local worker consumes the outbox and stores run/step/approval state.
**Reason:** The first useful workflow slice should be testable with AI disabled and should not acquire permissions by describing an action. Human decisions bind to the exact workflow version, event and step digest.
**Scope:** The current local SQLite implementation has API-managed definitions and approvals, plus a durable scheduled job for approval expiry. It has no editor UI, general scheduled triggers/actions, external email/refund actions, PostgreSQL worker queue, or release-grade concurrency evidence. Those require separate design and authorization work.

## ADR-017 — Keep scheduled work durable and separate from event delivery

**Status:** Accepted for the local demo.  
**Decision:** Persist scheduled jobs in a tenant-scoped `background_jobs` table separate from the immutable event outbox. Jobs carry a type, validated payload, idempotency key, request hash, due time, bounded attempt count and expiring worker lease. The first handler expires workflow approvals. Approval creation enqueues the job in the same transaction; an approval decision cancels it while pending. Expiry handling is idempotent, and a stale job completes as a no-op.
**Reason:** Event delivery and delayed work have different scheduling and lifecycle needs. A durable, lease-based job record survives process restarts without making the outbox mutable or introducing an in-memory timer as the source of truth.
**Scope:** SQLite demo only. The worker queue has no generic module/plugin handler contract, authoring UI, PostgreSQL adapter, operator dashboard, or release-grade concurrency evidence. Jobs are delivered at least once and handlers must be idempotent.

## ADR-018 — Bind PostgreSQL tenant context to one transaction

**Status:** Accepted as the PostgreSQL implementation contract; live database validation remains open.  
**Decision:** A PostgreSQL unit of work checks out one pool client, issues `BEGIN`, sets `app.tenant_id` with a bound parameter and transaction-local `set_config(..., true)`, runs all callback queries on that same client, and then commits or rolls back before releasing it. Tenant membership must be checked by trusted application authorization before calling this boundary. Tenant tables use explicit RLS policies with both `USING` and `WITH CHECK`; missing context must deny access. The runtime role is distinct from the migration owner and is neither superuser, table owner where practical, nor `BYPASSRLS`; use `FORCE ROW LEVEL SECURITY` on tenant tables where compatible.  
**Reason:** PostgreSQL applies a transaction-local setting only for the current transaction, and pooled transactions must use one checked-out connection. RLS defaults to deny when no policy applies, while superusers, `BYPASSRLS` roles and normally table owners bypass it. These properties make connection scope and role separation essential to a meaningful tenant boundary.  
**Security limit:** A custom setting is not proof of tenant membership. Code with the same database role can set it, so it is defense-in-depth against query mistakes by trusted application code, not containment for arbitrary SQL injection or a compromised app role. Always bind values, derive tenant identity from authenticated membership, and enforce application authorization independently.  
**Scope:** `withPostgresTenantTransaction` and fake-client unit tests establish only the transaction-call contract. The codebase still uses synchronous SQLite `DatabaseSync` calls and has no async storage port, PostgreSQL driver/adapter, migrations, RLS schema, role provisioning or live tenant-isolation test. Do not mark the PostgreSQL release gate complete until those exist and run against PostgreSQL.

## ADR-019 — Migrate identity persistence through a domain-specific async repository

**Status:** Accepted for the first persistence migration slice.  
**Decision:** Authentication, sessions, login throttling and account lifecycle routes depend on an async `AuthRepository` and an `AuthTransaction` unit of work. The local profile implements that contract with `SqliteAuthRepository`. The repository owns SQL, and mutations plus their audit/outbox writes commit or roll back together. The HTTP layer owns password verification, authorization and response shaping. Keep repository methods tied to identity operations instead of exposing generic SQL or synchronous `DatabaseSync` handles. Migrate other bounded contexts independently after the identity contract is verified.  
**Reason:** PostgreSQL operations are asynchronous and must bind related writes, tenant context and audit records to one checked-out connection. Moving one domain boundary at a time makes that change visible and testable while preserving the no-service local SQLite profile.  
**Scope:** The identity routes use this async repository, and only the SQLite implementation exists. Other contexts are migrated separately; stock and fulfillment routes have their own contract under [ADR-020](#adr-020--migrate-stock-and-fulfillment-through-a-domain-specific-async-repository). There is no PostgreSQL identity adapter or live database test, and this decision does not establish a general storage abstraction or production tenant isolation.

## ADR-020 — Migrate stock and fulfillment through a domain-specific async repository

**Status:** Accepted for stock mutation and order fulfillment routes.
**Decision:** Receipt, transfer, cycle-count, order reservation, pick and shipment routes depend on `InventoryMutationRepository`. Its local SQLite adapter owns tenant-filtered reads and writes, stock and order transaction boundaries, idempotency records, movement posting and paired audit writes. The HTTP layer keeps authentication, authorization, schema validation and response shaping. Keep the port specific to these stock operations; do not expose generic SQL or a `DatabaseSync` handle to route handlers.
**Reason:** Stock posting and fulfillment must preserve atomic balance, reservation, movement, idempotency and audit behavior while the persistence boundary moves incrementally toward asynchronous database drivers. A domain-specific contract lets a future adapter adopt PostgreSQL transactions without changing these HTTP routes.
**Scope:** These six command routes use this contract. The SQLite adapter still runs synchronous `DatabaseSync` calls behind async methods; this is a migration seam and does not provide non-blocking I/O, PostgreSQL support, RLS or multi-writer guarantees. Catalog and workflow state use their own repository seams; worker queue persistence remains SQLite-specific. API and direct repository tests cover route invariants, rollback, idempotency and tenant-scoped lookups; dedicated PostgreSQL and concurrency validation remain open.

## ADR-021 — Move catalog access behind an async repository

**Status:** Accepted for local product and location catalog routes.
**Decision:** Product and location lists, catalog snapshots, creation and versioned updates depend on `CatalogRepository`. Its SQLite adapter owns tenant-filtered reads, optimistic version checks, duplicate checks, deactivation guards and transactions that pair mutations with audit writes. HTTP routes retain schema validation, authorization and response codes.
**Reason:** Catalog is another bounded context needed before replacing SQLite with an asynchronous shared database. Keeping SKU/UOM and location code/kind immutable, preserving live stock, and enforcing required receiving/shipping locations must remain part of the repository transaction.
**Scope:** Only the local SQLite implementation exists and it calls synchronous `DatabaseSync` behind async methods. This does not provide PostgreSQL support, RLS, production tenant isolation or multi-writer guarantees. API and repository tests cover catalog behavior, rollback and scoped lookups; broader PostgreSQL and concurrency validation remain open.

## ADR-022 — Move workflow definition persistence behind an async repository

**Status:** Accepted for local workflow definition management.
**Decision:** Workflow definition listing, creation and optimistic versioned updates depend on `WorkflowDefinitionRepository`. Its SQLite adapter owns tenant-scoped SQL, immutable version rows, content hashes and transactions that pair definition changes with audit writes. HTTP routes retain authentication, authorization, payload validation and response handling. Runtime state uses a separate repository boundary under ADR-023; queue operations remain SQLite-specific.
**Reason:** Definitions are a bounded persistence area that can move toward an asynchronous database without changing the validated workflow DSL or UI/API authorization boundary. Immutable versions and rollback on failed audit writes must hold before PostgreSQL support is added.
**Scope:** Only the SQLite implementation exists and it calls synchronous `DatabaseSync` behind async methods. This does not provide PostgreSQL support, RLS, production tenant isolation or multi-writer guarantees. Dedicated repository tests cover immutable versions, tenant scope and audit-failure rollback. Runtime state has a separate boundary under ADR-023; queue operations have a separate contract under ADR-024.

## ADR-023 — Move workflow runtime state behind an async repository

**Status:** Accepted for local workflow execution and notification state.
**Decision:** Workflow run creation and plan persistence, pending-approval decisions and expiry transitions, and run/approval/notification read models depend on `WorkflowRuntimeRepository`. The SQLite adapter owns tenant-scoped queries and transactions that pair approval changes, continuation steps, notification writes, scheduled-expiry-job cancellation and audit writes. Workflow orchestration still computes deterministic plans through the domain package. Outbox delivery and background-job claiming/completion remain in the existing SQLite queue helpers.
**Reason:** Runtime state needs the same asynchronous persistence seam as definition management while preserving idempotent event handling, digest-bound approvals, expiry behavior and atomic audit/job state transitions.
**Scope:** Only the local SQLite implementation exists; it calls synchronous `DatabaseSync` behind async methods. This is not a PostgreSQL adapter, RLS policy, production tenant-isolation proof or multi-writer guarantee. Direct runtime-repository tests verify tenant-scoped reads and rollback on audit failure. Worker queue methods use a separate boundary under ADR-024; repository audit writes use the port in ADR-025.

## ADR-024 — Put worker queue operations behind an async contract

**Status:** Accepted for local outbox consumption and workflow expiry jobs.
**Decision:** Worker outbox claiming, acknowledgement, retry, dead-letter listing/replay and workflow approval-expiry job enqueue/claim/cancel/complete/retry depend on `WorkflowQueueRepository`. The SQLite adapter wraps the existing lease and idempotency helpers. It shares the same `DatabaseSync` connection as workflow transactions so expiry-job writes remain atomic with approval and audit state. Repository audit writes call `appendAuditEvent` through the async port described in ADR-025.
**Reason:** The worker and dead-letter API should depend on explicit asynchronous queue operations rather than direct SQLite helpers, while retaining lease ownership, bounded retries, replay audit and job idempotency.
**Scope:** Only the SQLite adapter exists and its methods call synchronous helpers. The contract does not by itself provide a transaction-bound PostgreSQL queue adapter; migrations and queue schema remain SQLite-specific. Tenant scope and transaction participation are covered by adapter/API tests, but no PostgreSQL queue or RLS behavior has been validated.

## ADR-025 — Put repository audit writes behind an async port

**Status:** Accepted for repository-managed identity, inventory, catalog and workflow writes.
**Decision:** Audit-producing repositories depend on the shared `AuditEventRepository` contract. Their SQLite adapter, `SqliteAuditEventRepository`, writes the audit row and outbox row through the same `DatabaseSync` connection as the business transaction. Callers await `append()` before committing so asynchronous writer failures roll back the associated business change. Authentication keeps its transaction-scoped writer callback, now explicitly supporting and awaiting a promise.
**Reason:** Business repositories need an explicit persistence boundary for audit/outbox writes. Async propagation makes transaction failure behavior clear and gives a future adapter a place to bind audit persistence to the same database transaction.
**Scope:** The only implementation is SQLite and still delegates synchronously to `appendAuditEvent`; it opens no separate transaction. There is no PostgreSQL audit adapter or transaction-bound audit implementation. Some route-level and database-helper audit writes remain SQLite-specific, and this does not create a general async storage port or establish PostgreSQL/RLS behavior. Tests verify async writer rejection rolls repository operations back.

## ADR-026 — Keep the first procurement slice bounded and transactionally coupled to stock

**Status:** Accepted for the local WMS demo.
**Decision:** Store a minimal tenant-scoped supplier directory and purchase orders in a procurement repository. Post PO-line receipts through the inventory mutation boundary so receipt quantity, lot/expiry, stock movement, PO status, idempotency, audit and outbox commit or roll back together. The first slice supports partial receipt into an active receiving location; it snapshots SKU/name/UOM on each line and does not infer supplier pricing or document accounting.
**Reason:** The first useful inbound workflow must connect expected quantities to actual stock without allowing PO received quantities and the ledger to diverge.
**Scope:** The first supplier/PO repository was local SQLite. The basic supplier record remains name/email/phone; versioned product offers, PO-line supplier-term snapshots and pack/minimum enforcement are added later under ADR-050. Broader partner records, PostgreSQL procurement composition, RLS and concurrent-receipt evidence remain open. PO editing/cancellation, barcode scans, discrepancy handling and managed putaway were added in later decisions. The basic quality-inspection gate was added in ADR-027. Direct receipt and PO receipt remain distinct API commands.

## ADR-027 — Gate newly received stock through a basic quality disposition

**Status:** Accepted for the local WMS demo.
**Decision:** Every new direct or purchase-order receipt must land in an active receiving location and create a pending, tenant-scoped quality inspection in the same inventory transaction. Until disposition, its quantity is unavailable to transfers and reservations. Admins and warehouse managers may split pending quantity exactly into accepted, held and rejected amounts with a required reason. Held/rejected stock moves to an active quarantine location; held stock can later be split into accepted/rejected, with accepted quantity moved back to receiving. Quarantined stock tied to an unresolved hold or rejection cannot be cycle-count adjusted. Existing receipt movements are migrated as accepted so an upgrade does not freeze previously usable stock.
**Reason:** A received quantity should not become pickable before an authorized quality decision, and quarantine disposition must stay aligned with the inventory ledger and audit trail.
**Scope:** This is a basic local SQLite workflow with no templates, sampling, discrepancy workflow, rejected-stock disposal/return, serial checks, production concurrency evidence or PostgreSQL adapter. Managed putaway is defined separately in ADR-028. The PO's physically received status is independent from QC acceptance. Rejected quantities remain quarantined until a future explicit disposition feature.

## ADR-028 — Track and suggest managed putaway work

**Status:** Accepted for the local WMS demo.
**Decision:** Accepted receipt quantities create tenant-scoped putaway tasks in the same transaction as the quality disposition; accepting held stock back into receiving creates a separate task. A task records its receipt inspection, exact product/lot/source, suggested destination, quantity and partial completion state. Completion posts an exact-lot movement and updates task progress with the same idempotency, audit and outbox transaction. Existing accepted receipt stock and accepted hold-release movements are backfilled only up to the unreserved, non-pending quantity still at receiving. Suggestions are deterministic: expired lots go to quarantine; otherwise prefer a same-SKU location, then fewer distinct SKUs, then storage before pick-face, then code order. Operators may override the suggestion within the same warehouse.
**Reason:** QC release currently leaves accepted units at the receiving dock. Explicit work and destination guidance make the next physical step visible and traceable while preserving the movement ledger as source of truth.
**Scope:** This is a local SQLite increment. Suggestions do not account for capacity, hierarchy, dimensions, product handling compatibility, congestion, work batching or barcode confirmation. Manual receiving transfers within a warehouse remain supported and advance matching tasks. The former cross-warehouse rejection is superseded by ADR-045; that decision permits only one-step storage/pick-face transfers and still requires receipt stock to be put away locally first. The flow does not replace future capacity-aware slotting, discrepancy handling, mobile scanning, or PostgreSQL/concurrency validation.

## ADR-029 — Make warehouse locations hierarchical while keeping stock on leaves

**Status:** Accepted for the local WMS demo.
**Decision:** Use the existing tenant-scoped `locations.parent_id` relation to create and reparent arbitrary-depth location trees within one warehouse. Return warehouse identity, code-based paths and depth in catalog and operational reads. Only active operational leaf locations can be used by stock operations. A parent must be an active, stock-free storage, pick-face, quarantine, zone, aisle or rack location in the same warehouse. Reject cycles, occupied parents, cross-warehouse reparenting, and deactivation while active children remain. `GET /api/v1/locations` returns active operational leaves; catalog reads include the full hierarchy, including inactive and structural records.
**Reason:** Warehouse staff need to identify an operational bin within larger zones/aisles, while stock balances, reservations and movement history require one unambiguous physical location. Preventing stock at parent nodes avoids double-counting a container and its children.
**Scope:** This is application-enforced hierarchy over the current local SQLite schema. Warehouse creation and warehouse-scoped flows are covered separately by ADR-030. Organization-level hierarchy, physical dimensions, capacity checks and capacity-aware putaway suggestions remain open; direct database writes outside the repositories are not covered by the application rules. PostgreSQL enforcement and concurrency evidence remain open.

## ADR-030 — Scope locations and fulfillment to a warehouse

**Status:** Accepted for the local WMS demo; its cross-warehouse transfer restriction is superseded by ADR-045.  
**Decision:** Allow admins and warehouse managers to create tenant-scoped warehouses with unique codes and IANA timezones. Locations can be assigned to a warehouse and use `zone`, `aisle` and `rack` as non-operational structural kinds. Orders and purchase orders are assigned to one warehouse at creation. Order reservation and dispatch, PO receipts, QC quarantine/release and putaway stay within their assigned warehouse. When this decision was first accepted, manual transfers also stayed within one warehouse; that restriction was later superseded by ADR-045. Existing orders and POs receive the tenant's first warehouse during migration, and database triggers reject null or cross-tenant warehouse references.  
**Reason:** Inventory, reservations, receiving and dispatch need a clear warehouse boundary so a workflow cannot silently draw stock or receive goods at another site. Structural location kinds make physical paths readable while leaves remain the only stock-bearing locations.  
**Scope:** This does not implement organization-to-facility hierarchy, per-user warehouse grants, stock transfers between warehouses, physical capacity, or production-grade tenant/concurrency controls. The cross-warehouse transfer restriction is superseded by ADR-045; orders, purchase orders, QC and putaway still remain in their assigned warehouse. New warehouses do not receive locations automatically; operators must configure active receiving and shipping leaves before using inbound and outbound warehouse workflows.

## ADR-031 — Provide verified local SQLite backup and restore commands

**Status:** Accepted for the local demo.  
**Decision:** Create backups with SQLite `VACUUM INTO`, then verify database integrity, foreign-key consistency and required Squirrel tables. Never overwrite an existing backup. Restore only after explicit CLI confirmation; validate the backup, require the target to be offline, create a verified pre-restore snapshot, stage the replacement beside the database and retain the replaced file for recovery.  
**Reason:** The local demo needs a straightforward recovery path before users experiment with persistent warehouse data. Validation catches incomplete or unrelated files before replacement, while an automatic safety copy protects the current data.  
**Scope:** These commands are local maintenance tools, not a production backup service. They do not encrypt or upload backups, schedule copies, guarantee cross-database recovery or replace separate off-device backup retention.

## ADR-032 — Validate configured product barcodes at receiving

**Status:** Accepted for the local WMS demo.
**Decision:** Products may have one optional barcode, unique within the tenant. Store the trimmed scan value without case folding or numeric conversion so Code 128 payloads and leading zeroes survive. When a product has a barcode, both direct and purchase-order receipt commands require a scanned value and compare it exactly after trimming surrounding whitespace. A supplied scan for a product without a configured barcode is rejected. Barcode mismatch fails before stock, purchase-order, idempotency, audit or outbox state is committed.
**Reason:** Receiving needs a deterministic guard against posting a physically scanned item under the wrong selected SKU, while products without a scannable identifier remain usable.
**Scope:** This validates one product-level string only. Variants, multiple identifiers per product, GS1 parsing, lot scans and product-barcode confirmation during picking remain open. Location-code confirmation for stock operations is specified in ADR-042. Mobile camera or dedicated scanner support, PostgreSQL and concurrency evidence are also open.

## ADR-033 — Enforce leaf capacity by product unit volume

**Status:** Accepted for the local WMS demo.
**Decision:** Products may store a positive integer `unitVolumeCm3` measured per one product UOM. Operational leaf locations may store an optional positive integer `capacityCm3`; no configured value means unlimited. Any stock increase into a capacity-controlled leaf checks projected on-hand volume across all products, including reserved units. A configured destination requires every product already stored there and every incoming product to have a unit volume. Capacity cannot be set below existing stock or on a parent location. Putaway suggestions skip capacity-controlled locations that cannot fit the full task; a task can still be completed partially into available space. Use exact integer arithmetic at milli-quantity precision.
**Reason:** Capacity limits must protect every stock-in path, not only automatic putaway, and a single explicit volume measure can be implemented before weight, package geometry and handling constraints are modeled.
**Scope:** This is a volume estimate in the local SQLite demo. It does not account for weight limits, irregular shapes, orientation, stacking, usable-space margins, aisle/rack aggregation, hazardous-goods compatibility, congestion or concurrent production writers. Capacity fields are not a production safety certification. PostgreSQL transactions and concurrency behavior remain open.

## ADR-034 — Persist tenant module activation separately from local package discovery

**Status:** Accepted for the local declarative module runtime.
**Decision:** Keep package discovery rooted in the local `modules/` directory, but persist tenant activation in SQLite. The first registry bootstrap enables only packages already present; packages discovered later start disabled. Admins can enable/disable modules using optimistic state versions. A module required by another enabled module or referenced by the published/draft dashboard cannot be disabled. Layout writes and module data reads require tenant activation. Activation changes are coupled to audit/outbox records in one transaction.
**Reason:** Local package presence describes what the server can load; tenant activation records which capabilities that tenant has approved. Separating the two gives a bounded lifecycle control without executing arbitrary extensions or treating filesystem installation as user consent.
**Scope:** This is a local SQLite demo slice. It does not install archives, verify signatures, grant individual capabilities, execute connectors or mutations, migrate module-owned configuration, or provide full module rollback. A changed package version fails closed and cannot be re-enabled until configuration migration support exists. Multi-tenant/RLS and concurrent production behavior remain unverified.

## ADR-035 — Schedule deterministic workflows with version-bound interval ticks

**Status:** Accepted for the local SQLite workflow runtime.
**Decision:** Support interval triggers from 1 to 10,080 minutes using the durable background-job queue. A scheduled job stores the tenant, workflow ID, immutable workflow version, due time and deterministic event ID. The worker rechecks that exact version is still active, then writes a scheduler audit/outbox event, one workflow run and the next tick in one SQLite transaction. Lease retries reuse the event ID and idempotency key. Definition updates/deactivation cancel pending ticks; claimed stale ticks complete without a run or recurrence. Missed intervals are skipped rather than replayed in a burst.
**Reason:** Recurring checks should execute through the existing deterministic workflow planner and durable job semantics, without adding executable code, a second run path or duplicate side effects after worker lease loss.
**Scope:** This decision covers fixed elapsed-time intervals. Cron scheduling is added by ADR-037 and IANA time-zone support by ADR-040; external or inventory mutation actions, PostgreSQL queue/worker support, distributed concurrency guarantees and broader workflow actions remain open. A scheduled tick records the workflow creator as the configured actor and tags its origin as scheduler; it does not claim that a person manually initiated the run.

## ADR-036 — Inspect and replay exhausted local background jobs

**Status:** Accepted for the local SQLite workflow runtime.
**Decision:** Expose tenant-scoped dead-letter listing and replay for approval-expiry and scheduled workflow jobs through admin-only API routes and the existing Job queue page. Replay is allowed only while the job remains dead-lettered; it resets attempts, clears the last error, makes the same job available immediately and keeps its ID, type, payload and original scheduled time. The reason, prior attempts/error and job target are recorded in an audit/outbox event in the same SQLite transaction. Scheduled ticks recheck their immutable definition version in the normal handler; approval expiry remains idempotent if its approval has already been resolved.
**Reason:** Operators need a controlled recovery path for durable jobs after fixing the underlying cause, with tenant isolation, audit attribution and the same lease/idempotency behavior as the original worker flow.
**Scope:** Local SQLite and admin-only recovery. This adds neither a PostgreSQL queue nor production concurrency guarantees. Replaying a job does not change domain state directly; the existing worker handler determines whether work is still applicable.

## ADR-037 — Add version-bound cron triggers to workflows

**Status:** Accepted for the local SQLite workflow runtime.
**Decision:** Add five-field cron expressions to the existing deterministic workflow definition and durable schedule queue. Support numeric values, comma lists, ascending ranges, positive steps, English month/day names and common calendar macros (`@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`, `@midnight`, `@hourly`). The initial implementation evaluates in UTC. When both day-of-month and day-of-week are restricted, either may match; when either begins with `*`, both fields must match. Cron ticks use the existing deterministic event ID, immutable-version guard, transactional run/audit/outbox writes, lease retries, cancellation and job dead-letter recovery. Late cron ticks coalesce missed occurrences and schedule the next match strictly after processing.
**Reason:** Calendar schedules need the same durable and idempotent execution semantics as fixed intervals, with a constrained parser and no arbitrary code or external scheduler dependency.
**Scope:** Seconds, `L`, `W`, `#`, `?`, descending ranges and production-grade distributed scheduling remain open. Expressions with no occurrence in a complete Gregorian 400-year cycle cannot be activated. The initial UTC-only implementation was extended by ADR-040.

## ADR-039 — Keep the first Squirrel Brain provider optional and read-only

**Status:** Accepted for the local WMS demo.
**Decision:** Define a provider-neutral Brain contract and implement one OpenAI chat-completions-compatible adapter. With no endpoint/model environment configuration, Brain remains disabled. Local loopback endpoints may use HTTP; remote endpoints require explicit enablement, HTTPS and an API key. The first assistant exposes only four server-registered read tools—navigation help, aggregate inventory metrics, per-product/location inventory lookup and product lookup—and never accepts provider URLs or credentials from browser requests. Prompts and answers are not persisted; the audit event stores provider/model, tool IDs, outcome, duration and failure code.
**Reason:** Provide a usable provider-switching seam and a small read-only vertical slice without making AI a dependency of core WMS flows or giving the model write authority. Keeping tool execution server-side preserves normal role checks and prevents arbitrary tool names or arguments from becoming commands.
**Scope:** Native Ollama, Anthropic Messages API and OpenAI-compatible protocols are implemented; there is no on-device adapter, provider setup UI, encrypted persistent credential store, full retrieval/planning/confirmation pipeline, write proposal path, conversation persistence, local model packaging or benchmark evidence. Remote provider selection is an operator-controlled environment choice and sends the current prompt/read-tool result to that endpoint. Provider setup, URL policy, protocol parsing and tool boundaries are covered by `tests/brain.test.mjs`; live-provider behavior and API rate-limit/audit integration remain unverified.

## ADR-038 — Edit the constrained workflow DSL in the admin UI

**Status:** Accepted for the local workflow demo.
**Decision:** Provide an admin-only structured editor for the existing versioned trigger and step contract: exact event, fixed interval or cron triggers with a configurable IANA time zone; typed conditions; human approval; persisted notifications. The editor saves through the existing optimistic-version API, controls activation and can preview a side-effect-free plan. Its sample-preview route accepts only a definition and sample details; the server supplies the signed-in tenant and actor and derives the trigger event type.
**Reason:** Admins need a practical way to create and inspect the supported workflows without hand-writing API payloads or letting the browser choose security-sensitive event identity fields. Reusing the existing parser and planner keeps the editor within the same deterministic contract.
**Scope:** This does not add executable code, external actions, inventory mutations, email, approval policy configuration or workflow editing for non-admin roles. API versioning, permissions and side-effect-free sample preview are covered by `tests/api.test.mjs`; browser visual review remains open.

## ADR-040 — Evaluate workflow cron schedules in an explicit time zone

**Status:** Accepted for the local SQLite workflow runtime.
**Decision:** Add an optional IANA `timeZone` to five-field cron triggers and validate it with the server's `Intl.DateTimeFormat` time-zone database before saving. Existing definitions and new definitions without a value use `UTC`. Cron matching uses local calendar fields; nonexistent local times during a daylight-saving jump are skipped, and repeated local times during a clock rollback each represent a matching instant. Durable job IDs remain based on the resolved UTC instant, so repeated wall-clock times remain distinct and retries remain idempotent.
**Reason:** Operators need schedules that follow warehouse working hours year-round while old definitions retain their existing behavior. Resolving each local wall-clock minute to valid UTC instants handles daylight-saving gaps and folds without changing the durable queue's identity model.
**Scope:** This supports the current restricted five-field grammar and local SQLite scheduler. The editor accepts an IANA zone string; there is no organization time-zone inheritance or time-zone discovery picker. Unit tests cover UTC defaults, IANA validation, local-time offsets and daylight-saving gaps/folds; scheduler-level DST recurrence, broader cron syntax, PostgreSQL scheduling and production concurrency guarantees remain open.

## ADR-041 — Keep replenishment suggestions deterministic and confirmation-gated

**Status:** Accepted for the local WMS demo.
**Decision:** Calculate the reorder trigger as `reorderPoint + safetyStock` and projected supply as usable stock plus outstanding open/partially received PO quantities, pending inspections, and accepted non-expired stock still at receiving. Show a suggestion only below the trigger. Its refill target is the configured maximum stock, or the trigger when no maximum is set. Safety stock defaults to zero and does not reserve stock for customer orders. Suggestions are product-level across the selected view scope, sorted by largest shortage and shown on the dashboard and replenishment page. If a product has an active preferred supplier offer, or exactly one active offer, show that supplier and round the proposed purchase quantity up to its minimum and order multiple. Creating an open purchase order remains a separate user-confirmed action and requires procurement permission plus edit access to the selected warehouse; it does not email or contact the supplier.
**Reason:** Provide a deterministic, reviewable reorder path that can prepare common orders quickly without silently committing external spend or duplicating expected supply.
**Scope:** Local SQLite supplier-offer and procurement adapters only. Background auto-ordering, budget limits, configurable approval workflows, supplier communication, historical-demand forecasting, warehouse-specific allocation, forward-pick replenishment, PostgreSQL procurement composition and production concurrency evidence remain open. API coverage exercises stock/receipt/QC/putaway, offer selection, pack rounding, permissions, purchase-order validation and line snapshots.

## ADR-042 — Verify scanned location codes for stock operations

**Status:** Accepted for the local WMS demo.
**Decision:** Reuse each location's immutable `code` as the expected scan value; no separate location-barcode registry is introduced in this slice. Direct and PO receipts require the destination `locationScanCode`. Transfers and putaway require `sourceLocationScanCode` and destination `locationScanCode`; cycle counts require the counted location's code; QC inspect/release require the physical source and, when stock moves, the destination; order picks require a `locationScans` entry for every used source location and the shipping staging leaf. The server trims and compares codes exactly inside the inventory mutation transaction. Missing or mismatched scans fail before a stock mutation or quality decision commits. Audit details record verified codes.
**Reason:** Product barcode validation protects item identity. Checking the physical source and destination location at the server boundary reduces the chance of posting stock against an unintended bin while keeping location identity simple and stable.
**Scope:** This validates location codes in the local SQLite flows and supports keyboard-wedge browser inputs. A location-label registry, GS1, camera/mobile scanner integration, PostgreSQL and production concurrency evidence remain open.

## ADR-043 — Record supplier outcomes without settling them

**Status:** Accepted for the local procurement demo.
**Decision:** Discrepancy resolution requires one typed supplier outcome (`supplier_credit`, `replacement`, `refund`, `no_action` or `other`) and a short note. The immutable report-time order/line/SKU/warehouse context remains the source for history and access checks. Existing resolved records without the field stay unclassified after migration. Recording an outcome is an audited decision only; it does not post stock, alter receipt quantities, create accounting entries or claim that a supplier settlement actually occurred.
**Reason:** Operators need a consistent, reviewable record of what the supplier agreed to do while the local demo has no supplier-credit ledger, replacement receipt linkage or accounting integration.
**Scope:** This does not execute credits/refunds, schedule or reconcile replacement deliveries, update PO quantities, issue customer refunds, or provide financial/tax records. Settlement, accounting and supplier document integration remain future work.

## ADR-044 — Keep advance shipment notices separate from physical receipt

**Status:** Accepted for the local procurement demo.
**Decision:** Store PO-linked shipment notices and line snapshots as informational records. Notices capture the expected arrival, tracking reference, ordered-line identity and expected quantity; only an `announced` notice may transition to `arrived` or `cancelled`. Non-cancelled notice quantities are bounded by the PO ordered quantity and protect the PO warehouse and referenced line identity from conflicting edits. Creation and transitions are version-guarded where mutable, idempotent and audited.
**Reason:** A delivery estimate or carrier status must not silently become inventory. Receiving still needs the established scanned, lot-aware and quality-gated PO receipt path so the ledger reflects goods only when an operator records them.
**Scope:** Arrival/cancellation records do not post stock, create receipt rows, change received quantities or settle supplier outcomes. This local slice has no carton/handling-unit hierarchy, carrier integration, ASN-to-receipt allocation, or production concurrency evidence. A PO line referenced by any notice cannot be deleted while the notice history remains.

## ADR-045 — Keep Brain dashboard proposals unsaved until admin confirmation

**Status:** Accepted for the local WMS demo.
**Decision:** Offer `dashboard.propose_layout` only to admins making an explicit dashboard-layout change request. The model may select enabled visual modules and propose bounded grid geometry; the server generates widget IDs, uses each module's validated default config, and validates the complete layout. The proposal includes the current layout version and its canonical layout hash is recorded in the assist audit event, but no dashboard revision is created or changed. The admin reviews the proposed widgets and explicitly saves them through the existing versioned dashboard API as a draft; publishing remains a separate admin action. All other Brain tools remain read-only.
**Reason:** Provide a concrete first confirmation-gated AI configuration path while keeping model output away from direct persistence, arbitrary module configuration and publication. Reusing the existing layout validator and optimistic version guard keeps the proposal under the same authorization and validation path as the manual Studio.
**Scope:** This covers only dashboard widget choice and geometry in the local demo. It does not add general AI plans, confirmation tokens, write-capable tools, workflow/stock/account changes, configurable widget settings, persistent assistant state or model evaluation. API coverage and visual review for this proposal path remain open.

## ADR-046 — Save AI workflow proposals inactive and data-only

**Status:** Accepted for the local WMS demo.
**Decision:** Offer `workflow.propose_definition` only to admins making an explicit workflow-creation request. Allow only the enumerated operational event triggers and one to three `condition` or in-app `notification` steps. Generate the workflow ID on the server and validate the resulting definition with the existing parser. The proposal call creates no workflow row or scheduled job; its assist audit event records provider/model/tool, proposal kind and canonical definition hash. The admin reviews and explicitly saves through `POST /api/v1/workflows` with `active: false`. Activation stays a separate admin action.
**Reason:** Add a useful first AI-assisted automation path without allowing model output to execute stock mutations, external communication, schedules or arbitrary code. Keeping definitions inactive until a second admin action makes the save confirmation distinct from activation.
**Scope:** AI proposals currently exclude approval steps, schedule triggers, email, connector actions and inventory mutations. Manual workflow authoring still supports a broader trigger/step contract. This is a local demo behavior; dedicated API coverage, UI visual review, general write proposals/confirmation, persistent assistant state and model evaluation remain open.

## ADR-049 — Probe only the configured Brain provider with synthetic input

**Status:** Accepted for the local WMS demo.
**Decision:** Allow admins to check the currently configured provider through one fixed, no-side-effect tool-call probe. The route accepts no provider, endpoint, model or credential input; it reports only connectivity, whether the expected tool call returned the bounded `{ ok: true }` shape, and elapsed time. Remote probes require a fresh explicit confirmation for every attempt. Limit attempts to three per user per minute and audit metadata without prompts, provider responses or credentials.
**Reason:** Operators need a way to distinguish endpoint/model connectivity problems from missing tool-calling support without creating a web settings surface that stores provider keys or accepts arbitrary URLs.
**Scope:** This is a manually triggered diagnostic, not comprehensive provider discovery or a guarantee of tool-call behavior on every model prompt. Provider settings remain operator-managed in the process environment and require an API restart; credential storage, model selection UI, live-provider evidence and dedicated API/browser coverage remain open.

## ADR-050 — Keep product supplier offers versioned and PO creation user-confirmed

**Status:** Accepted for the local SQLite WMS demo.
**Decision:** Store up to 20 tenant-scoped supplier offers per product, with at most one preferred offer. Each offer may carry supplier SKU, currency-specific unit cost, lead time, minimum quantity and order multiple. Offer edits use the product's optimistic version, require catalog and procurement permissions plus edit access to every warehouse, and write an audit event in the same SQLite transaction. When supplier offers exist for a product, a purchase-order line must use one of those suppliers and satisfy the offer's minimum and order multiple. New PO lines snapshot supplier SKU, unit cost and currency; received PO lines retain their original terms. A replenishment suggestion uses the preferred active supplier, or the sole active supplier where exactly one exists, and rounds the purchase quantity to its minimum and pack multiple. The user must confirm before Squirrel creates an open PO; creation sends no email or external request.
**Reason:** Make recurring order preparation quick while keeping product/supplier relationships explicit, guarding commercial data, preserving historical terms and requiring an authorized user's confirmation before a real purchase order is recorded.
**Scope:** SQLite is the only runtime adapter. PostgreSQL has schema groundwork but no supplier/procurement adapter or API composition. No scheduler, automatic spend threshold, approval workflow, budget rule, supplier email, EDI or other external supplier communication is implemented. Supplier cost snapshots are not exposed in the stock-reader PO projection. Current coverage checks tenant scope, version conflicts, preferred supplier choice, pack/minimum validation, warehouse permissions, audit creation and immutable PO-line terms after receipt; duplicate supplier-SKU and supplier-offer audit rollback cases remain untested.

