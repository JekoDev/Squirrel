# Squirrel Module Contract and Plugin SDK

**Version:** Contract v1 (architecture target)  
**Purpose:** Let Squirrel UI, workflows, APIs, and Brain discover capabilities without executing model-generated code.

## Implemented runtime slice (2026-12-03)

Install module manifests and schemas as independent regular files. The loader rejects symbolic links and files with additional hard links. Copy files into an operator-controlled directory and finish updates before starting the API.

The contract below describes the wider architecture target; the current implementation supports a deliberately smaller local subset:

- The API loads declarative packages from the local `modules/` directory. A SQLite or PostgreSQL lifecycle registry stores per-tenant enablement and the package version last recorded for that tenant. New tenants start with only the two bundled core packages enabled. Existing tenant settings are preserved. Admins can enable or disable a package in the Module Library. Tenant changes use optimistic state versions, block disabling required dependencies or modules used by the current dashboard/draft, enforce activation before layout save/publish/restore, and write audit/outbox events transactionally.
- Contract v1 currently accepts the manifest fields used by the two example packages. It checks JSON Schema Draft 2020-12 files with Ajv, package-relative file paths, size limits, declared capabilities/permissions, dependency versions/cycles, and required visual data-action dependencies.
- Visual modules can use only the compiled `metric-card` renderer. The web app renders manifest configuration as text and does not execute package code.
- `pnpm run module:create -- --module-id leafypaw.inventory.my-card --name "My card" --name-de "Meine Karte"` creates a localized declarative visual-module starter package. It references the built-in read-only stock summary, uses the `untrusted` trust tier and refuses to overwrite an existing output directory. Use --metric to select unitsOnHand, activeSkus, lowStockCount or openOrderCount. The runtime validates rendered data against schemas/data.schema.json. Run `pnpm module:test modules/leafypaw.inventory.my-card` to check tests/card.json, permissions, activation, API data and dashboard publication against a temporary SQLite database.
- Logic actions can bind only to a host command ID on the server allowlist. The runtime validates action input/output, checks role-derived permissions, and currently executes read-only actions only. The two examples show a stock summary card backed by a host-registered stock summary command.
- `trustTier` is descriptive metadata in this local runtime; it does not prove publisher identity or package provenance. A local package version change fails closed and cannot be re-enabled until configuration migrations are supported. Connector modules, writes, AI tools, workflow actions, module-owned migrations, archive installation/signatures, per-tenant capability grants, and executable extensions are not enabled.
- A timed-out handler's result is discarded, but JavaScript work already started by that trusted host handler cannot be forcibly stopped. Current registered handlers are read-only.

These examples verify the first loader/registry slice. They do not complete the module SDK or Nest/Studio phase in `IMPLEMENTATION_PLAN.md`.

The scaffold is a starter for the currently supported visual module shape; it is not an archive installer or a generator for custom executable logic. Place a generated package under `modules/`, restart the local API, then enable it from Module Library. New packages are disabled until an admin chooses to activate them.

The current Nest/Studio slice stores one shared overview layout (schema v2). It validates each widget against the loaded visual module and its config schema, enforces non-overlapping 12/8/4-column desktop, tablet and mobile grids, and uses deterministic full-width stacking when a narrow-screen placement is not customized. The latest 50 immutable revisions include draft/published state; admins edit via keyboard-operable move/resize buttons, save a draft, publish it separately, or restore a published revision into a new draft. Per-user/role audiences, drag-and-drop, undo/redo and theme tokens remain architecture targets.

## 1. Module kinds

| Kind | Purpose | Runtime |
|---|---|---|
| `visual` | Table, chart, KPI, form, scanner, calendar, document, map/status, notification, or domain-specific view | Closed Squirrel renderer component; configuration is JSON |
| `logic` | Validated domain command, calculation, lookup, rule, workflow action, or trigger | Core application command or constrained worker/WASM handler; never arbitrary UI-side code |
| `connector` | Import/export, webhook, ERP, e-commerce, carrier, printer, device, SQL read source, EDI or file adapter | Bridge worker with per-connector credentials and allowlisted capabilities |

A package can declare several modules, but each module has one stable `moduleId` and kind. Core capabilities are published through this same contract. In the target design, modules are tenant-enabled and permission-scoped.

## 2. Manifest contract

Manifest is UTF-8 JSON, validated against a versioned Squirrel manifest schema. IDs use reverse-DNS or publisher namespace (for example `leafypaw.inventory.stock-ledger`). Versions follow SemVer; breaking input/output/config or capability semantics require a major version. Dependencies pin a compatible version range and declare optionality. Unknown capability names are rejected.

```json
{
  "contractVersion": "1.0",
  "moduleId": "leafypaw.inventory.available-stock",
  "publisher": "leafypaw",
  "version": "1.0.0",
  "kind": "visual",
  "name": { "en": "Available stock", "de": "Verfügbarer Bestand" },
  "description": { "en": "Stock by item and bin", "de": "Bestand nach Artikel und Lagerplatz" },
  "license": "SEE-LICENSE-IN-REPOSITORY",
  "trustTier": "core",
  "dependencies": [],
  "configSchema": "schemas/config.schema.json",
  "inputSchema": "schemas/input.schema.json",
  "outputSchema": "schemas/output.schema.json",
  "capabilities": ["inventory.read"],
  "permissions": ["inventory.read"],
  "actions": [],
  "events": [{ "name": "inventory.balance.changed", "schemaVersion": 1 }],
  "renderer": { "component": "inventory.stock-table", "minClientVersion": "1.0.0" },
  "grid": { "minW": 3, "minH": 2, "maxW": 12, "maxH": 12, "resizable": true },
  "aiTools": [{ "toolId": "inventory.search-stock", "title": { "en": "Search stock", "de": "Bestand suchen" }, "risk": "read" }],
  "errorCodes": ["INVALID_FILTER", "SCOPE_DENIED"],
  "docs": { "en": "docs/en.md", "de": "docs/de.md" },
  "i18n": { "en": "locales/en.json", "de": "locales/de.json" }
}
```

All schema paths are package-relative and must resolve inside the package archive after normalization. Reject traversal, duplicate module IDs, unsupported external `$ref` fetches, oversized manifests, unknown renderer components, or undeclared permissions.

## 3. Required module fields and semantic rules

Every module declares:

- Stable ID, publisher, SemVer, kind, display name/description, declared license and trust tier.
- Contract/schema version and compatible Core/client range.
- Input, output and config JSON Schemas (Draft 2020-12 or a documented supported subset), with max lengths, ranges, enums and explicit unknown-field behavior.
- Actions and events, their schemas, authorization permissions, idempotency behavior, side-effect risk, timeout and retry classification.
- Dependencies, optional dependencies, permissions/capabilities, localization keys, documentation and deprecation/migration metadata.
- For visual modules, an allowlisted renderer key, grid constraints, supported breakpoints, accessibility label strategy, data bindings and required permissions.
- For Brain exposure, concise localized tool description, strict parameter schema, output schema, examples if useful, risk classification, confirmation policy, idempotency and success-evidence rule.
- Error codes with retryability and safe user-facing message keys.

### Example action descriptor

```json
{
  "actionId": "inventory.transfer.create",
  "inputSchema": "schemas/transfer-input.schema.json",
  "outputSchema": "schemas/transfer-output.schema.json",
  "permission": "inventory.transfer.create",
  "risk": "inventory_mutation",
  "idempotency": "required",
  "transaction": "core_unit_of_work",
  "timeoutMs": 5000,
  "retry": "never_without_same_idempotency_key",
  "confirmation": "policy_required"
}
```

## 4. Authoring and runtime rules

1. **Validate** archive size, path safety, publisher metadata, manifest, every schema, duplicate IDs, declared capabilities and dependency graph before install.
2. **Resolve** dependencies and compatibility before enablement. Enablement is atomic; a failed migration leaves the previous module version active.
3. **Grant** capabilities explicitly per tenant and connector. UI install/enable is not an implicit data-access grant.
4. **Migrate** module-owned configuration with declared deterministic migrations and dry-run preview. Core-owned business tables are migrated only by Core migrations.
5. **Execute** module actions only through a host-issued request context containing tenant, actor/service, trace ID, deadline, granted capabilities, authorization function and safe storage/query interfaces. No raw database handle or ambient process environment is passed.
6. **Return** schema-valid outputs and typed safe errors. Host records time, result code, correlation, permission decision and idempotency result.
7. **Disable/uninstall** stops new work, drains or cancels jobs according to policy, preserves posted business records and audit, and makes data export/deletion explicit.

### Trust tiers

- `core`: reviewed first-party modules shipped with Core, still subject to permissions and schema validation.
- `verified`: package provenance/signature and compatibility reviewed, limited to documented APIs.
- `untrusted`: declarative-only by default. Cannot request network, secrets, file, arbitrary query or privileged actions without explicit admin grant and runtime isolation.

Never execute a third-party Node package inside the API process. The initial SDK supports declarative visual modules and workflow compositions of registered commands. If executable extension code is later introduced, use an out-of-process worker or WASM/WASI sandbox with explicit capability RPC, CPU/memory/fuel limits, wall-clock deadline, deny-by-default network, tenant-bound storage, and kill/restart behavior. The API still validates inputs and outputs.

## 5. Visual modules and grid configuration

Layouts reference component IDs only. They store `layoutSchemaVersion`, page ID, breakpoint configs, module instance ID, module version, `x/y/w/h`, order, config, data source, filters, audience and a stable key. The frontend maps known component IDs to compiled components. HTML, CSS, JS, React source, SQL and `eval` are never part of a layout or theme. The current implementation is limited to the overview layout described above; the remaining fields are target contract, not supported layout fields today.

Grid validation checks module installation/enablement, permission requirements, module constraints, JSON schemas, data binding type compatibility, filter bounds, maximum widget count and tenant quotas. The local API enforces that modules referenced by a new draft, publish or restore are enabled for the tenant. Publish creates an immutable version with hash and author. Rollback selects a previous validated version; it does not overwrite history. Import is a staged, previewed, schema-validated operation with no secrets or untrusted executable content.

The local slice supports responsive per-breakpoint placement with deterministic fallback and keyboard-operable move/resize controls. Drag-and-drop, touch-specific controls, focus management for complex editing, and undo/redo remain open. A module that cannot render at a requested size should show a clear constraint state, not clipped inaccessible controls.

## 6. AI tool definitions

Tool definitions are derived from module descriptors but filtered for the signed-in actor, selected tenant, current screen/task context, installed modules, data classification and risk policy before they reach the model. The model receives only a small relevant subset. Parameters use strict schemas; tool descriptions state permitted effect and limitations in the user's locale.

A tool call returns an execution receipt containing `executionId`, `status` (`proposed|awaiting_confirmation|committed|rejected|failed`), `resultRef`, safe summary and audit correlation ID. Only a committed receipt may be summarized as successful. A mutating tool may first return a preview digest and required confirmation; its second call must carry a short-lived, actor-bound confirmation token for that exact digest and target version.

The model never receives hidden secrets. Tool output is minimized and marked as untrusted data in subsequent model context. No tool may invoke arbitrary SQL, file paths, shell, JavaScript, or plugin installation.

## 7. Connector module requirements

Connector manifest additionally declares:

- Protocol and supported direction (`read`, `write`, or `both`), object schemas and mapping versions.
- Credential type and secret references; never static credentials in package/config export.
- Host allowlist or device-local interface, network scope, endpoint path templates and required outbound permission.
- Rate limits, pagination/cursor support, batch size, webhook signature expectations, and retryable/permanent error map.
- Import conflict policy, dedupe key, write idempotency and watermark semantics.
- PII/data categories accessed, retention and deletion behavior.
- Contract test fixture/mock profile and external system versions tested.

## 8. Packaging, compatibility, and review

Use content-addressed package archives with a manifest checksum and optional publisher signature. Verify checksum/signature on install and every update. Store publisher/version/hash and consent/grant changes in audit. Core API compatibility is explicit and tested; do not silently auto-upgrade a module that changes behavior or permissions. Security fixes may be recommended immediately, but tenant activation follows a controlled migration.

CI for each module validates schemas, translation completeness, permission declarations, dependency graph, contract tests, documented examples, package path safety and generated API/tool docs. A module is not labeled verified without the review evidence and version tested.

## 9. Contract-test checklist

- Unknown or invalid config/input/output is rejected.
- Every action enforces declared permission server-side and tenant scope in queries/results.
- Duplicate idempotency key returns the original receipt and does not repeat effect.
- Expired deadline, cancellation, timeout, malformed output and dependency failure produce typed outcomes.
- Manifest cannot request unknown permissions, arbitrary renderer, external schema fetch, path escape or undeclared secret.
- Layout export/import excludes secrets and invalid data does not become active.
- Deprecated schemas have an explicit migration path; rollback restores a known-valid prior config.
