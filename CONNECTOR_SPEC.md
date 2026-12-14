# Squirrel Bridge — Connector Contract

**Version:** Connector SDK v1 target.  
**Status:** The `@squirrel/connectors` SDK runs through an initial durable worker queue and has contract tests against an in-memory mock catalog API. A local product CSV/JSON import-preview/commit and export slice is also implemented; no external-system adapter has been exercised in an authorized test environment.

## 1. Connector architecture

Bridge is an adapter framework for moving typed data across Squirrel and an external system. All connector work runs in a worker process separated from the HTTP API. The worker receives a tenant-, connector-, actor/service-, deadline- and capability-scoped job. It never writes Core tables directly; it submits validated commands or staged import batches through Core application services.

```mermaid
flowchart LR
  Studio[Studio connector setup] --> Core[Core: policy + secret ref + mapping]
  Core --> Runs[(Durable connector_runs queue)]
  Outbox[(Transactional outbox)] --> Core
  Runs --> Worker[Bridge worker]
  Worker --> Adapter[Connector adapter]
  Adapter --> External[External system / device]
  Adapter --> Stage[Validated staging batch]
  Stage --> Core
  Adapter --> Receipt[Connector receipt + audit]
```

Connector categories: REST/GraphQL/OpenAPI; CSV/Excel/JSON/XML; EDI; SFTP; SAP APIs (including OData/Business One where documented and configured); Odoo/ERPNext; commerce; carriers/accounting exports; SQL read-only data sources; webhooks; printer/barcode/RFID/handheld interfaces; MQTT/IoT. A category declaration does not mean every vendor/version is implemented.

The local product transfer slice includes `POST /api/v1/bridge/products/import/preview`, idempotent `POST /api/v1/bridge/products/import`, and `GET /api/v1/bridge/products/export?format=csv|json`. It validates bounded CSV/JSON product batches including optional tags (pipe-separated in CSV and arrays in JSON), reports row-level problems, rejects duplicate SKU/barcode conflicts, writes all products atomically with audit records, and limits export to active products. Inbound staging rows can be mapped to product fields with bounded dotted property paths using `POST /api/v1/bridge/connector-staging/batches/:batchId/preview`; admins can then use the matching `/commit` endpoint. Preview applies existing product validation and catalog conflict rules. Commit writes products, idempotency result, staging state, mapping hash and audit record in one transaction. Repeating the same commit returns the original products without duplicates. These are authenticated Core API paths; mapping expressions and array indexes are not supported.

The SDK validates configuration, request and result schemas, tenant/connector context, scoped secret access, cancellation, deadlines and safe error/retry/outcome states. A separate worker now executes runs from the tenant-scoped SQLite `connector_runs` queue. Queue records have idempotency keys, bounded payloads, leases, bounded retry for classified transient failures, audited dead-letter replay, and durable result receipts. Credential-like fields are rejected from persisted requests; adapter configuration and secret values are not stored in the queue. An expired outbound lease moves to `outcome_unknown` so it cannot be resent automatically. Confirmed inbound results are atomically stored as `pending_review` staging batches with row-level records/issues and connector receipts; they do not mutate inventory until an administrator previews and commits them. Admins can review staged rows, inspect unknown outcomes and replay dead letters from the processing-queue screen. Contract tests use an in-memory mock catalog API and a mock worker adapter. The runtime registry has no configured vendor adapter or persisted connector/secret setup yet. Unknown-outcome resolution, network mock server and vendor adapters remain future work.

## 2. Adapter interface

```ts
interface ConnectorAdapter {
  readonly descriptor: ConnectorDescriptor;
  validateConfig(config: unknown): ConnectorConfigValidation;
  testConnection(config: unknown, context: ConnectorContext,
      signal: AbortSignal): Promise<ConnectorConnectionTest>;
  run(request: ConnectorRunRequest, config: unknown, context: ConnectorContext,
      signal: AbortSignal): Promise<ConnectorRunResult>;
  verify?(receipt: ConnectorReceipt, config: unknown, context: ConnectorContext,
      signal: AbortSignal): Promise<boolean>;
}
```

`ConnectorContext` provides tenant ID, connector ID, run ID, scoped secret accessor, deadline, allowed hosts/device interface, trace and cancellation. It does not expose a DB handle, full process environment, filesystem root, or generic credential listing. `run()` accepts only a schema-validated request and returns typed records/issues/cursor plus a receipt. Adapter exceptions are translated to stable safe error codes.

Descriptors declare:

- adapter ID/version, external product/system and exact tested version range;
- inbound/outbound objects and JSON Schemas, batch limits, cursor/pagination and mapping hooks;
- authentication kind/scopes and required secret names (not secret values);
- network hosts, protocol, rate/size/time limits and redirect policy;
- deduplication key and remote idempotency support/limitations;
- retryable vs permanent errors, rate-limit/backoff behavior, and whether remote outcome can be verified;
- data categories/PII, retention, logging and deletion behavior;
- contract fixture/mock and any unsupported fields/operations.

## 3. Configuration and credentials

Studio supports draft → validation → connection test → schema discovery (optional) → mapping preview → explicit grant → enable. Credentials are write-only after entry, stored encrypted through the Core secret provider, referenced by ID in config, excluded from layout/export/audit diff, and can be rotated/revoked without changing connector logic.

An administrator selects the remote system, base URL/host, region, account, auth scope and outbound allowlist. Reject user-provided per-record URLs. The worker validates scheme and DNS/IP at use time, blocks loopback/private/link-local/metadata addresses unless a specific trusted local endpoint is configured, rechecks redirects, sets TLS verification on, and enforces response size/time limits. Local printer and handheld adapters use explicit device configuration rather than pretending to be internet APIs.

Support bearer/OAuth2 client credentials, OAuth authorization code where user delegation is required, API keys, mTLS/certificates, signed webhooks, SFTP keys and database read-only credentials through a narrow secret interface. Avoid logging authorization headers, query credentials, signed URLs, full request/response bodies or personal data.

## 4. Mapping and data flow

Mappings are immutable, versioned JSON definitions. A field mapping can select a source path, apply a finite list of typed transformations (rename, trim, parse date/decimal, UOM map, enum map, lookup by scoped key, split/combine string, conditional default), enforce required/nullable rules and specify destination field. No embedded JavaScript, regex with unbounded runtime, template code or SQL expression is allowed. Transform steps have bounded size and deterministic tests.

Every import runs as:

1. Fetch/read source into bounded staging with source checksum and cursor.
2. Validate envelope/schema and normalize encodings, decimal/date/time zone, barcodes and UOM.
3. Apply mapping version; produce per-row issues with source row number and safe field path.
4. Deduplicate using connector+remote ID or configured natural key; detect changed remote version/cursor and conflict.
5. Show dry-run counts/samples and authorize the import scope.
6. Submit valid groups through Core commands with source ID and idempotency key.
7. Persist committed, skipped, conflicted and rejected row results, cursor and receipt.

An import is not atomic across the whole file unless explicitly supported; row/group commits are resumable and idempotent. User sees exactly which rows were accepted and which need correction. Never silently drop invalid rows.

Every export declares object set, fields, filter, destination, audience and purpose. Apply field/record authorization before serialization, cap rows/bytes, encrypt staged output where sensitive, and expire it by policy. A generated CSV/Excel workbook must neutralize formula injection for values beginning with spreadsheet formula markers and preserve type/locale metadata in companion documentation.

## 5. Synchronization and external side effects

- Event-driven exports consume transactional outbox events; polling imports store a durable cursor and last-success receipt. Webhooks are signature-checked, timestamp-bounded, replay-protected and immediately acknowledged only after durable enqueue.
- Each run has tenant ID, connector ID, version, actor/service, mapping version, direction, idempotency key, time window/cursor and correlation ID.
- Retry only transient network/rate-limit/server errors; exponential backoff has maximum attempts and deadline. Do not retry validation/auth/permanent business errors blindly.
- If a timeout leaves remote outcome unknown, mark `outcome_unknown`, do a remote idempotency/reference lookup before retry, or require operator reconciliation. Do not falsely say “failed” if the remote side may have committed.
- Use remote idempotency keys when documented; otherwise use deterministic Squirrel IDs and reconciliation queries. Connector retry policy documents each remote endpoint's idempotency guarantees.
- Outbound operations require the same risk-based authorization/confirmation as their manual Core action. The AI cannot send connector payloads around a policy gate.
- Connector disable stops new runs and drains/cancels safely; revoking credentials blocks future access. Re-enabling requires a connection test and explicit cursor/resume policy.

## 6. Canonical IDs, data contracts, and reconciliation

`external_identity` maps `(tenant_id, connector_id, remote_object_type, remote_id)` to a Squirrel object ID and retains remote version/ETag, last-seen time and mapping version. No remote ID can refer across tenants. On import conflict, choose explicit policy: `reject`, `update-permitted-fields`, `manual-review`, or domain-specific merge. Never generic last-write-wins on posted inventory or financial records.

Inventory imports use opening-balance/adjustment commands with reason, author, source document and optional supervisor confirmation, not direct balance overwrite. Master-data updates can use field-specific ownership and concurrency version. Financial exports include exact amounts/currency/tax snapshots but do not assert that a third-party accounting system accepted or filed them until it returns a verified receipt.

## 7. Vendor-specific status and compatibility

The framework defines adapters and fixtures, but a vendor name in the list does not imply a shipped or tested connector. For each connector version, record `implementationStatus` (`contract_only|mock_tested|sandbox_tested|production_system_tested`), system/product edition, endpoint/API version, test date, credentials/data scope, known limitations and supported directions. “Odoo connector” or “SAP connector” without that record is not a compatibility claim.

At architecture start, there are no external credentials or vendor test environments. SAP EWM/OData, SAP Business One, Odoo, ERPNext, commerce, carrier, accounting and industrial-device integrations are therefore **not yet real-system tested**. Implement a mock server/fixture for the first supported endpoints and contract tests first. The exact upstream API version and rate/auth behavior must be confirmed from that vendor's current official API documentation before adapter implementation. Do not copy proprietary implementation code or assets.

## 8. Connector security and observability

- Separate worker identity/host from API where possible; only Bridge worker has configured egress.
- Enforce tenant and connector scope on every secret read, staging row, job and receipt.
- Apply allowlisted egress, DNS/IP checks, TLS validation, credential rotation and remote rate controls.
- Parse XML with external entities/network access disabled; parse CSV/Excel with row/column/cell/zip-bomb limits; JSON/XML depth and size are bounded.
- MQTT topics are allowlisted; use TLS/client credentials, tenant/topic ACL, retained-message policy and message dedupe. Device commands require explicit capability and audit.
- Store sanitized metrics/logs: run ID, counts, duration, error code, remote status and cursor digest. Detailed rejected samples have stricter access and retention; secrets and unnecessary PII are omitted.
- Alert on repeated auth failure, unexpected host, data volume spike, stalled cursor, high rejection ratio and repeated unknown outcomes.

## 9. Contract-test checklist

1. Connector SDK contract checks reject invalid config/request/result schemas, external schema references, tenant mismatches and oversize payloads with safe error codes.
2. The mock API contract test covers paginated records, cursor use, stable receipts, required secret scope, cancellation and safe adapter errors.
3. Schema and mapping reject malformed/oversize/date/decimal/UOM/barcode inputs with row-level errors.
4. Duplicate webhook/import/export retries cause at most one domain effect where idempotency is supported.
5. Cross-tenant IDs, secrets, mapping references and cursors cannot be accessed.
6. SSRF tests cover IPv4/IPv6 loopback/private/link-local, DNS rebinding, redirect, encoded host and metadata service.
7. Connector timeout/429/5xx/auth/invalid response/outcome-unknown paths produce correct state and retry behavior.
8. Export filters/fields obey permission checks; spreadsheet-formula payload is safe.
9. Mapping version replay yields deterministic outputs; unsupported remote changes halt with a clear contract error.
10. For actual integration claims, a documented test against the named vendor sandbox/system passes for every advertised operation and supported API version.
