# Requirements

## Product intent

Squirrel is LeafyPaw's self-hostable, local-first business framework. Its first module pack is a serious WMS. Product name and slogan: **Squirrel — Small brain. Big warehouse.** AI configures existing modules and calls authorized tools; deterministic code owns business rules and records.

## Product-level requirements

| ID | Requirement | Acceptance evidence |
| --- | --- | --- |
| REQ-001 | Core WMS flows work without an AI provider or Internet access. | Demo can receive, store, reserve, pick, ship, count and report against local data with AI disabled. |
| REQ-002 | Stock changes are deterministic, auditable and concurrency-safe. | Ledger, balance reconciliation and concurrency tests cover duplicate/reordered commands and competing reservations. |
| REQ-003 | Server-side authorization scopes every API action by tenant, role and resource. | Permission and cross-tenant tests; UI visibility is not the enforcement layer. |
| REQ-004 | Modules are versioned, schema-validated and permission-scoped. | Sample module can be installed/configured with no Core source changes; invalid contracts are rejected. |
| REQ-005 | Users can build responsive dashboards from approved visual modules. | Persisted versioned layout round-trips and validates across configured breakpoints. |
| REQ-006 | Local AI can propose valid dashboard/workflow changes through explicit tools. | Provider is optional; proposals are schema-checked, permission-filtered and confirmed when required. |
| REQ-007 | AI action success is reported only from confirmed tool execution results. | Harness records planned, denied, failed, canceled and completed states distinctly. |
| REQ-008 | Offline mobile work is explicit, replay-safe and conflict-visible. | Sync tests cover retries, duplicate delivery, server outage, stale reads and inventory conflict review. |
| REQ-009 | External integrations have versioned contracts, credential handling and observable failures. | Mock and connector contract tests run without real vendor credentials; external status is separately disclosed. |
| REQ-010 | Squirrel installs and runs locally with no paid or cloud dependency. | Documented local demo command, health check, migration, backup and restore evidence. |
| REQ-011 | English and German are supported from the first UI architecture. | No user-facing strings hardcoded outside localization resources; locale formatting is tested. |
| REQ-012 | Release preparation includes security, developer, user, API and plugin documentation. | Required docs, CI and dependency/third-party notices are present. |
| REQ-013 | Tax/accounting calculations are deterministic and configurable; no unsupported compliance claim is made. | Tax rules carry source/version and jurisdiction configuration; compliance status is stated per connector/jurisdiction. |
| REQ-014 | Model quality/resource claims are based only on reproducible measurements. | Benchmark dataset, runner/version/config and raw result summary are committed; unrun models are marked unmeasured. |
| REQ-015 | AI can operate every supported app capability that the signed-in user is authorized to use. | Each exposed action uses a typed tool backed by the same server-side domain command and permission checks as the UI; ambiguity triggers a clarification instead of choosing a target; changes get risk-appropriate previews, confirmation and verification. |
| REQ-016 | Deliver the [24 selected 1.0 extensions](docs/release-1.0.md), including the visual workflow node editor. | Record implementation and verification against R01–R24, with explicit deployment and device limitations. |

## Current conformance snapshot

- REQ-015 supports local serial and lot commands with missing-field prompts and numbered SKU choices. A free-form question also triggers this choice when the model calls inventory.trace for a reused serial without a matching SKU in the question. The server checks the current visible choices again before resolving a number.

- REQ-001 is partial: users with catalog permissions can create multiple warehouses and maintain same-warehouse trees with zone/aisle/rack structure; only operational leaves can hold stock. The demo supports receipt, transfer/putaway, count adjustment, pick confirmation, package-based full/partial shipment and order reservation without AI. Orders reserve and dispatch within their selected warehouse; optional backorders reserve available stock and support manual warehouse-scoped retries. Versioned assigned pick tasks and immutable packages with exact serial links are available. Product unit volume and optional leaf capacity in cm³ are enforced, but weight/dimension/handling constraints, product variants, organization-level hierarchy and the complete warehouse flow remain open.
- REQ-014 has [local CPU measurements](BENCHMARKS.md), raw traces with artifact hashes and offline scoring tests. Ten public model tasks and two deterministic controls are insufficient for broad model quality claims.
- REQ-015 has [local warehouse and date clarifications](docs/stock-valuation.md#closing-balances) for stock valuation. Numbered choices are checked against the actor’s warehouse scope at execution. The web client marks these requests local-only.
- REQ-013 has a [draft journal contract](docs/shipment-journal.md) with per-currency reconciliation and explicit limitations. No destination accounting system or jurisdiction is certified.
- REQ-002 also has [local process recovery evidence](docs/postgres-stock-contention.md#process-crashes) for receipt retries across commit and worker retries across notification acknowledgment.
- REQ-002 has local SQLite and PostgreSQL evidence. The [two-process reservation test](docs/postgres-stock-contention.md) checks duplicate receipts, competing multi-line orders, rollback, cancellation, delayed replay and reconciliation of ledger receipts, stock and lot balances, reservations and audit/outbox records. Production-scale concurrency and failure recovery under sustained load require separate deployment evidence.
- REQ-015 is a product requirement and remains partial: Brain currently has permission-filtered help/inventory/replenishment/product reads, warehouse-scoped lot/serial trace and aggregate movement reports plus narrow dashboard, workflow, internal-barcode, product-create/update including tags, admin user-create, customer-order and supplier purchase-order creation/cancellation proposals. User passwords remain local; order proposals resolve only existing active customers and exact active product SKUs, require warehouse edit access, and save through the normal idempotent reservation command after confirmation. Purchase-order creation proposals resolve existing suppliers and exact active SKUs, require `procurement.manage` and warehouse edit access, and use the normal idempotent purchase-order route after confirmation. Cancellation proposals bind to one exact PO number, show ordered/received/outstanding quantities and the current version, and require explicit confirmation through the normal cancel route; stale state is rejected. Most supported app functions do not yet have AI tools. The AI tool registry must never imply access, and each server command must recheck the same actor, tenant, warehouse and resource scope as the manual route.
- REQ-003 is partial: fixed roles and server-side route checks protect the local demo; sessions scope current auth, WMS, catalog, procurement, quality, workflow and dashboard routes by tenant. Operator-allowlisted local provisioning creates a tenant and first admin atomically; membership management, broader record/field/module scopes and PostgreSQL RLS remain incomplete.
- REQ-010 is partial: the local demo has no paid or cloud dependency; production migrations and tested backup/restore are absent.
- REQ-011 is partial: EN/DE covers the main demo workflows; the selected language persists, updates the document language and drives quantity/date/currency formatting, but untranslated UI strings and broader locale/time-zone/UOM formatting remain.
- REQ-012 is partial: project, API and security docs exist; CI, security scanning and release process are still open.
- REQ-004 is partial: declarative local modules are schema/path/dependency validated, and admins can enable or disable packages per tenant with dependency and dashboard-use guards. Installing archives, signature review, configuration migrations and per-tenant capability grants remain open. REQ-005 has the shared dashboard Studio slice; audience assignment and multiple pages remain open. REQ-006 through REQ-009, REQ-013 through REQ-015 remain partial or unverified. See PROGRESS.md and FEATURE_MATRIX.md for evidence and scope.

## Scope boundaries

- No production code generation by the AI.
- No AI authorization, tax determination or direct unrestricted database, shell or filesystem access.
- No implication that a configurable tax/valuation feature is a certified accounting product.
- No claim that a connector works against a real vendor until tested against that vendor/environment.
- No external release, GitHub publication, paid API call or customer-data model training without explicit authorization.
- No mandatory cloud, subscription, external model API or commercial inference service.

## Initial vertical slice

1. Start locally with a seeded demo organization, warehouse, locations and products; authorized users can maintain the basic catalog and operational locations.
2. Receive quantity into a location and append a stock movement.
3. Show on-hand/available inventory and movement history.
4. Create a customer order, reserve available quantity, execute pick and ship.
5. Count inventory and record a reasoned discrepancy without deleting history.
6. Compose and persist a dashboard from versioned modules.
7. Optionally ask a configured local provider to propose dashboard edits; validate and apply via authorized tools.

Every step remains usable through ordinary forms/buttons when the AI provider is absent.
