# Roadmap

The [1.0 scope extension](docs/release-1.0.md) adds all 22 features rated above five, the visual node editor and a polished GitHub presentation with real screenshots and recordings. Earlier estimates predate this change. Release requires evidence for these additions alongside the existing gates.

This roadmap follows IMPLEMENTATION_PLAN.md; dates are intentionally not promised.

## Current milestone — Local WMS, identity and first platform slices

- [x] Support local lot and serial commands with German and English prompts and revalidate ambiguous serial choices against visible inventory.

- [x] Verify local PostgreSQL receipt retries across API crashes before and after commit, and notification deduplication after a worker crash before acknowledgment.

- [x] Verify local PostgreSQL Compose restart, same-cluster restore and a second independent cluster with recreated roles, fresh credentials, session revocation and runtime access checks.
- [x] Switch the API and worker to a restored PostgreSQL project with the source offline. Verify rejection of the old session and wrong MFA key, successful login after key recovery, stock and new event delivery. Off-host recovery and external key custody remain open.
- [x] Research, initial requirements and architecture contracts.
- [x] Local React UI and SQLite demo profile.
- [x] Add an admin-only, preview-first SQLite and PostgreSQL repair for aggregate and lot balance projections. Validate movement/reservation identity and feasibility, require explicit confirmation, write only derived projections and audit/outbox data in one transaction, and verify zero remaining mismatches before commit. Production recovery drills remain open.
- [x] Verify PostgreSQL tenant creation, initial administrator login, dashboard and module setup under an optional insert grant and source allowlist.
- [x] Verified local SQLite backup/restore commands with integrity checks, explicit restore confirmation and automatic pre-restore safety copy.
- [x] Optional authenticated archives for SQLite snapshots and closed dump files with independent key generation, readback verification and session revocation on SQLite restore.
- [x] Stream PostgreSQL backups into encrypted archives and verify a local application cutover from a copied archive. Wrong keys, corrupt copies and failed dump producers are covered. Off-host retention and key escrow remain open.
- [x] Receipt, managed putaway task/transfer, reservation, bin-to-dispatch pick confirmation, partial shipment, cycle count and movement history.
- [x] Pack picked order quantities into uniquely coded packages, preserve serial identities, void packages with an audited reason, and explicitly select packages for partial shipment. API/database coverage passes in the 220-test suite (219 passed, one environment skip); browser UI review and screenshot remain open. Waves, batch/zone picking and carrier labels/tracking remain open.
- [x] Serial-tracked orders have FEFO reservation, exact online/offline assigned-task pick scans, shipment movement links and API coverage for offline serial replay. Chrome verified encrypted queueing, rejection of a wrong serial and completion after simulated reconnection. Physical-device testing remains open.
- [x] SQLite and PostgreSQL read-only lot/serial trace search by SKU plus lot code or exact serial (optional SKU disambiguates reused serial codes), with visible lot-wide balances separate from exact serial state and paginated ledger, receipt, shipment, return and QC evidence. Transfers require view access to both warehouses; recall holds, customer notices and regulatory-grade genealogy remain open.
- [x] Server-verified exact location-code scans for receipt destinations, transfer/putaway source and destination, cycle counts, QC movements and pick sources/staging; failed scans do not post stock mutations.
- [x] Minimal supplier directory and purchase-order flow with idempotent partial receipt, lot/expiry tracking and outstanding-line quantities in the local SQLite profile.
- [x] Add multiple versioned supplier offers per product, preferred supplier and minimum/pack rules, permission-gated offer editing, immutable PO-line terms and a pack-aware replenishment action that creates an open PO only after an authorized user confirms. Scheduled auto-ordering, budgets, approval workflows, and supplier communication remain open.
- [x] Basic purchase-order receiving discrepancy reports for shortage, overage, wrong item, damage and documentation issues, with warehouse-scoped listing, audited resolution, immutable order/line/SKU/warehouse snapshots and recorded supplier outcomes; reports and outcome records do not post stock, alter receipt quantities or create accounting entries.
- [x] Filter receiving discrepancy history into a counted open-only queue or the complete record list; warehouse scope and resolution checks remain server-enforced.
- [x] PO-linked advance shipment notices with optional carton/handling-unit trees, immutable line/package snapshots, warehouse-scoped access and versioned, audited arrival/cancellation. When packaging is supplied, unique codes, same-notice parent links, bounded depth and exact leaf quantity totals are enforced; notices remain informational and physical receipt still uses the normal scanned PO flow.
- [x] Basic receipt QC gate: pending stock cannot be transferred/reserved; admins and warehouse managers can accept, hold or reject quantities, quarantine non-accepted stock and resolve held quantities.
- [x] Managed putaway tasks from accepted QC quantities, including repeat-safe legacy backfill, deterministic destination suggestions, partial task completion and expired-lot quarantine routing.
- [x] Role-gated product and location management plus multiple warehouses, zone/aisle/rack trees, leaf-only stock locations, warehouse-scoped purchase orders/receipts, and warehouse-scoped order reservation/dispatch.
- [x] Tenant-scoped product tags with canonical validation, versioned manual and Brain edits, translated catalog controls, and CSV/JSON import/export; SQLite migration and PostgreSQL migration/runtime grants are included. Product variants, custom attributes and media remain open.
- [x] First-run admin setup, local sessions, CSRF, fixed server-enforced roles and admin account lifecycle controls, plus self-service password change and admin reset with credential verification, audit and session revocation.
- [x] First declarative module loader with visual/logic examples and host-registered read action.
- [x] Responsive dashboard Studio slice with validated desktop/tablet/mobile layouts, draft/publish history, restore-as-draft and keyboard-operable controls.
- [x] Persist dashboard layout state and revision lifecycle through a tenant-scoped async repository; draft/publish/restore and audit/outbox writes are transactional, and module save/deactivation checks close the lifecycle race. SQLite and PostgreSQL share the dashboard routes and module transition checks.
- [x] Animated sidebar with a dark-to-light gradient, subtle nebula and particles, and brand-token-driven colors; selectable application-wide themes remain open.
- [x] Use the round logo in the main app and favicon, the hex variant on mobile, and a safe-area-padded maskable PWA icon; load Squirrel Brain as an on-demand page chunk. The main app chunk still exceeds Vite's advisory size threshold.
- [x] Establish shared semantic color tokens for the app shell, main surfaces, text hierarchy, borders and focus state; selectable themes and full component coverage remain open.
- [x] Persist English/German language selection, expose it through the document language, and apply it to quantity, date and currency formatting; complete UI translation and broader locale support remain open.
- [x] Automated API/domain suite (latest full run with 315 passing tests and one Windows symlink skip; see PROGRESS.md for details), strict TypeScript check, local working-tree and Git-history preflight tooling in CI, and Vite production web build. The run includes PostgreSQL auth, access-request, catalog and Brain-provider-settings adapter tests plus a production-container dependency boundary regression. The local PostgreSQL 16.16 run passed the integration checks for RLS, runtime grants and concurrent operations. Direct lot/serial trace-route tests cover lookup, duplicate-serial disambiguation, cursor pagination/scope, validation and no-view denial; protected routes without an explicit permission mapping are verified to fail closed. Visual/browser/device review remains open. The latest recorded production web build emitted a 777.61 kB main chunk, above Vite's 500 kB advisory threshold; see PROGRESS.md for the Vite workspace-source aliases. The full release audit remains open, and Git history cannot be scanned before there are commits. See PROGRESS.md for runner details and environment limitations.
- [x] Verify first-admin setup, password mismatch handling, sign-out, invalid login, German and English sign-in UI, signed-in overview and mobile navigation to Users in Chrome.
- [ ] Complete visual and interaction checks on remaining operational pages and physical devices.
- [x] [Two-process PostgreSQL stock test](docs/postgres-stock-contention.md) covering opposing product line order, duplicate receipts, competing reservations, duplicate cancellations, late retries and balance reconciliation.
- [ ] Production permission, tenant-isolation and concurrency tests.

## Next milestone — Persistent identity and production foundation (in progress)

- [x] PostgreSQL picker eligibility and versioned assignment via shared API routes, including concurrent assignment and audit/outbox tests.
- [x] PostgreSQL order list and exact lookup with warehouse filters, tax and price snapshots, pick tasks, serials, package history and returns.
- [x] PostgreSQL dashboard and inventory, warehouse-scoped movements, movement and capacity reports with CSV exports, and replenishment suggestions. The dashboard reads one consistent snapshot.
- [x] PostgreSQL supplier creation and listing, purchase order creation, versioned edits, cancellation and partial receipts. Discrepancy reporting and resolution are also implemented. Shipment notices support package trees, concurrent quantity checks and protected order lines. PostgreSQL supplier offer editing checks product versions, preferred suppliers, supplier item numbers and edit access across warehouses.
- [x] PostgreSQL cycle counts, warehouse-scoped decision history, stale balance checks and approval-gated serial corrections.
- [x] PostgreSQL manual transfers within and between warehouses, including lot rotation, serial eligibility, capacity and receiving task progress.
- [x] PostgreSQL inspection decisions, quarantine transfers, hold release, disposal and capacity-aware putaway with serial tracking and partial completion.
- [x] PostgreSQL direct receipts and customer returns into pending inspection. The live API test covers serial registration rollback, idempotency, concurrent returns and partial shipments.
- [x] PostgreSQL package creation, voiding and selected partial and full shipments through shared API routes.
- [x] PostgreSQL pick confirmations with shared scan validation, reservation splits, staging transfers, task claims and movement evidence.

- [x] SQLite-demo transactional audit/event outbox with leases, retries, dead-letter handling and safe archival of pre-outbox history.
- [x] Separate local worker that consumes the SQLite outbox and runs deterministic workflows with approvals, notifications, dry-run, bounded retries and admin-only dead-letter replay.
- [x] Admin UI to inspect the latest dead letters and replay one with an audited reason.
- [x] Extend the admin queue to inspect and replay exhausted approval-expiry and scheduled workflow jobs with an audited reason.
- [x] Durable local SQLite job queue for scheduled workflow approval expiry, with idempotency, leases, bounded retries, cancellation and migration backfill.
- [x] Durable interval-based workflow triggers, version-bound ticks, idempotent audit/run creation and recurrence in the local SQLite worker.
- [x] Support version-bound five-field cron triggers in the UTC-based runtime with missed-tick coalescing.
- [x] Add an admin workflow editor for event/interval/cron triggers and typed condition, approval and notification steps, with versioned saves and sample dry-run preview.
- [x] Configurable IANA time zones for cron schedules.
- [x] Start a tenant-scoped PostgreSQL worker with role and RLS checks, including one-shot execution and connector binding filters.
- [ ] General-purpose external/mutation actions, persistent connector configuration and credential provisioning.

- [ ] PostgreSQL adapter, migrations, RLS roles/policies and tenant-isolation suite.
  - [x] Run order creation, backorder allocation and cancellation through the shared Fastify handlers against disposable PostgreSQL. Verify competing retries and cancellation, serial release and reuse, and rejection after picking.
  - [x] Verify PostgreSQL warehouse directory and location access plus Fastify identity and warehouse request routes on the disposable database. Cover scoped manager rosters, approval, grant removal and session revocation.
  - [x] Add PostgreSQL customer creation, replay, versioned edits, scoped directory and exact name lookup. Resolve an order's warehouse with the current account and grant. Migration 0014 adds the initial order creation and reservation transaction.
  - [ ] Resolve warehouse access for PostgreSQL procurement, inspection, putaway and count records when those schemas are available.
  - [x] Start the API and worker against the same PostgreSQL database and test bootstrap, receiving, outbox consumption and tenant separation over HTTP.
  - [x] Move Brain product search, SKU/internal-barcode checks and order/PO proposal lookup data behind async catalog/customer/inventory repositories. The default composition uses SQLite.
  - [x] Define and unit-test the one-client, transaction-local tenant-context helper contract; this does not count as a PostgreSQL adapter or RLS evidence.
  - [x] Add a driver-neutral PostgreSQL migration runner and loader with ordered IDs, SHA-256 drift checks, a transaction-scoped advisory lock and bounded lock timeout, an initial identity/audit/outbox schema migration with forced tenant RLS policies, an executable CLI using `pg`, and a least-privilege runtime-grant template. Role creation/credentials, business-data migrations, live-server evidence and API integration remain open.
  - [x] Move identity/session/account routes behind an async domain-specific repository contract with a transactional SQLite adapter; add an initial PostgreSQL identity repository using the same contract.
  - [x] Move receipt, transfer, cycle-count, order reservation, pick and shipment routes behind an async stock-mutation repository contract with tenant-filtered SQLite transactions; workflow persistence is tracked in its own repository slices below.
  - [x] Move product/location catalog reads and writes behind an async repository contract with tenant-scoped SQLite transactions and atomic audit writes.
  - [x] PostgreSQL and SQLite workflow definitions, versioned updates, atomic schedule replacement and audit writes.
  - [x] PostgreSQL and SQLite workflow runs, approvals, expiry and notifications with transactional audit and scheduling. The PostgreSQL integration runs worker batches against a disposable database.
  - [x] Move worker outbox lease/retry/replay and scheduled-job operations behind an async `WorkflowQueueRepository` with SQLite and PostgreSQL adapters. PostgreSQL uses per-tenant claims, lease recovery, retry budgets and audited dead-letter replay for both queues.
  - [x] Move audit-producing repositories behind an async `AuditEventRepository`; the SQLite adapter uses the caller's connection and is awaited inside each business transaction. The PostgreSQL identity adapter writes its auth audit/outbox records transactionally; the queue adapter uses the shared PostgreSQL audit writer. Production worker startup and connector persistence remain open.
  - [x] Add a PostgreSQL warehouse-access-request repository and forced-RLS migration. Warehouse-manager authority is checked under a row lock so concurrent grant revocation cannot race approval; live integration coverage is configured in CI but remains unverified until a CI run succeeds.
  - [x] Add a PostgreSQL product/location catalog migration and repository with tenant RLS, transactional audit/outbox, idempotent imports, capacity guards and narrow runtime grants. Local PostgreSQL integration passed. The server still starts with SQLite.
  - [x] Add tenant-scoped PostgreSQL connector claims, recovery, admin replay, staging review and atomic product imports. Live partner adapters remain open.
  - [x] Move tenant Brain provider settings reads, saves and resets behind an async repository; the PostgreSQL adapter uses forced tenant RLS and shares a transaction with audit/outbox writes. Fake-client and SQLite rollback tests pass; live PostgreSQL coverage is configured but not run, and the API remains SQLite-composed.
  - [x] Add tenant-scoped PostgreSQL lot, lot-balance, append-only movement and serial identity/evidence tables with composite tenant/product/location/lot foreign keys, forced RLS and read-only runtime grants. The disposable-PostgreSQL integration is configured to cover cross-tenant reads, invalid movement and serial links, and immutable history; full serial workflow tables, inventory writes and API composition remain open.
  - [x] Move API and Brain warehouse authorization lookups behind an async `WarehouseAccessRepository` with a SQLite adapter. This is a migration seam; both runtime profiles now use it.
  - [x] Move the shared inventory projection, dashboard counts/totals, replenishment suggestions, order/package reads, movement history and movement/capacity report source rows behind `InventoryReadRepository`; scope QC, putaway, cycle-count, order and movement reads inside SQLite by visible warehouse. Report validation/formatting and PostgreSQL runtime composition remain open.
- [x] Persistent account-and-network login throttling in the local SQLite profile.
- [x] Server-enforced authenticator enrollment for admins or all roles, including first-admin setup, existing-session checks and a bilingual browser enrollment screen.
- [x] Serialize login and recovery limits across PostgreSQL pools and verify shared source-address throttling with two local API processes. Test tenant isolation and window expiry.
- [x] Opt-in single-hop TLS proxy mode with exact peer addresses, HTTPS origins and normalized client identity for throttling. Local TLS fixture verified Secure cookies, CSRF and address limits.
- [ ] Production-grade authentication configuration, email-based recovery/invitations, SSO options, site-specific reverse-proxy validation and throttling under production load. Local admin-managed password reset is implemented.
- [x] Local per-account warehouse view/edit grants, admin assignment UI and API-enforced WMS read/write scope; new accounts default to no warehouse access.
- [x] Local warehouse access requests: users request view/edit access; admins or warehouse managers with edit access to that warehouse can approve or deny with an audited decision.
- [ ] General resource policy framework beyond warehouse grants, PostgreSQL RLS and tenant-isolation evidence.
- [x] Local SQLite backup/restore path with test coverage; this does not establish a production backup service.
- [ ] Cross-database behavior tests before SQLite is treated as more than a demo profile.

## Following milestones

- [x] Run a [versioned German and English benchmark](BENCHMARKS.md) with two local GGUF models through the application API, score prompt-only comparisons and record runtime, memory and failures.

- [x] Estimate current and historical UTC closing warehouse stock from purchase receipt costs with missing-value coverage and currency subtotals.

- [x] Export a versioned [draft shipment journal](docs/shipment-journal.md) with balanced dispatch and return entries. Account mapping and target system imports remain open.

- [x] Optional product barcode registry and exact scan validation on direct and purchase-order receipts.
- [x] Exact location-code validation on direct/PO receipt destinations, both ends of transfer/putaway/QC movements, cycle counts, and pick sources plus shipping staging.
- [x] Product unit volume and operational leaf capacity in cm³, with movement guards and capacity-aware putaway suggestions.
- [x] Deterministic reorder-point proposals with dashboard preview and a full list page, accounting for available, incoming and accepted stock awaiting putaway.
- [x] Optional order backorders with partial FEFO reservation, visible shortage quantities and later warehouse-scoped reservation retries.
- [x] Persisted per-tenant enable/disable controls for locally installed declarative modules, with admin authorization, optimistic versions, dependency/dashboard guards and audit events.
- [x] Move picker eligibility and versioned pick-task assignment behind the async inventory repository; assignment, warehouse grant checks and audit/outbox commit together.
- [x] Resolve Brain warehouse-code filters through `WarehouseAccessRepository`; inaccessible and unknown warehouse codes receive the same denial.
- Complete versioned module registry lifecycle: add package installation/signature review and safe module configuration migrations; extend Studio with multiple pages, audiences, drag-and-drop, undo/redo and themes.
- Extended product/partner/procurement/receiving/quality/fulfillment/returns workflows, including inspection templates/sampling, settlement/accounting for recorded supplier credit/refund/replacement outcomes and location-label/scanner hardware integration; weight/dimension/handling constraints remain open.
- [x] Initial connector SDK runner with tenant/secret scope, JSON Schema checks, cancellation/deadlines, safe errors and mock catalog contract tests.
- [x] Durable connector worker queue with idempotency, leases, bounded transient retries, audited dead-letter replay and outbound unknown-outcome handling.
- [x] Persist validated inbound connector pages as tenant-scoped staging batches and review rows with receipts and row issues.
- [x] Extend the product CSV/JSON Bridge slice with admin staging-to-Core commit, bounded dotted-path mapping, catalog-aware preview and idempotent replay.
- Persisted connector/secret configuration, a network mock server and external vendor adapters remain open.
- [x] Add GitHub Actions checks for frozen install, TypeScript, tests and the production web build, plus structured issue and pull-request templates.
- [x] Configure CodeQL JavaScript/TypeScript security analysis, locked high/critical pnpm auditing, PR dependency review and weekly Dependabot updates; actual workflow runs and the full release audit remain required.
- [x] Provider-neutral Brain contract, native Ollama, Anthropic and OpenAI-compatible adapters, authenticated read-only assistant UI/API and bounded help/inventory/product tools.
- [x] Offline TOTP encryption key rotation across tenants with a read-only preview, confirmation bound to the reviewed state, rollback checks and verified PostgreSQL reversal. Production backup and key custody drills remain open.
- [x] Optional TOTP with protected enrollment, encrypted seeds, counter replay checks, session rotation and restart checks. Verified with synthetic codes. Physical authenticator testing and lost-factor recovery remain open.
- [x] Support saved recovery codes for password resets in SQLite and PostgreSQL. Independent recovery notifications, verified email and MFA recovery remain open.
- [x] List active sessions for the authenticated account and revoke other sessions individually with CSRF protection and audit. Browser labels are hints, not trusted device identity.
- [x] Verify two-tab logout with a pending count in Chrome, cancelled and confirmed removal, atomic protection against queue changes and switch to a viewer without warehouse grants.
- [x] Expose the session deadline through SQLite and PostgreSQL, warn before offline expiry and check Chrome cleanup after expiry or server revocation.
- [x] Encrypt IndexedDB snapshots and all four action queues, preserve existing record IDs on upgrade and verify interrupted migration, retry and scope cleanup in Chrome.
- [x] Check production web shell installation, offline reload, queued count persistence, reconnect, single approval movement and logout isolation against a stopped and restarted local server in Chrome. Physical devices still need testing.
- [x] Verify partial receipt with a lost response, replay, online inspection and offline putaway using the built client in Chrome with SQLite.
- [x] PWA app shell with an eight-hour tenant/user cache, cycle-count, assigned-pick and putaway queues, plus offline receipts for open PO lines in editable warehouses; all replay idempotently and server conflicts remain visible for review.
- [x] Generate a provisional local dependency/license inventory from the locked pnpm graph; unresolved package metadata and final notices remain part of the release review.
- [x] Answer shipment value questions with a deterministic local Brain tool and retain the warehouse filter across a numbered period clarification.
- [x] Report warehouse-scoped changes in shipped value across UTC dates from package dispatches and return receipts. Separate currencies, withhold incomplete totals and export opening and closing line values. General ledger integration remains open.
- [x] Initial operational movement report with inclusive UTC date range, warehouse visibility filter, daily/type/unit totals and matching CSV export.
- [x] Squirrel Brain can read bounded purchase-order status and outstanding line quantities by exact order number or warehouse, restricted to visible warehouses and without returning supplier contact data or internal IDs.
- [x] Squirrel Brain can read customer-order status for the exact SO number in the user message, reusing the Orders calculation and hiding orders outside visible warehouses.
- [x] Current warehouse-scoped capacity utilization snapshot for configured operational leaves, including known occupied volume, unmeasured stock visibility and matching CSV export; historical capacity trends remain open.
- [x] Capture optional manually configured tax rule jurisdiction, source and version on priced products and preserve them on order lines and CSV estimates. Automatic applicability, shared rules and legal verification remain open.
- [x] Partial product sale-price/tax configuration with immutable order-line snapshots, integer totals, rate breakdowns and CSV previews for ordered, shipped, returned and retained quantities; invoices, full tax profiles and accounting exports remain open.
- Provider discovery and external-provider selection UI, safe plan/confirmation harness, broader tool retrieval and held-out model evaluation.
- [ ] Broaden PWA/mobile task flows and shared-device/offline cache hardening; native camera scanning is now available for existing exact-match barcode/location fields on supporting browsers.
- Finance configuration, lot-specific inventory costing, accounting integrations, advanced analytics, localization completion, security hardening and release preparation.

## Release gates

No milestone establishes a complete product. LeafyPaw selected the [MIT License](LICENSE). The full audit in RELEASE_SECURITY_CHECKLIST.md is a required release gate before the first public Git upload. Public publication, real integration claims, tax/accounting claims, model results, supported production deployments and security certification each require their own evidence and approval.
