# Squirrel HTTP API

[Agent tools v1](agent-tools.md) covers permission-filtered tool discovery, stock clarification, draft review and receipts.

## Archived products

Deactivate a zero-stock product with the existing product PATCH operation. An administrator with edit access across all warehouses can call `POST /api/v1/products/{productId}/purge` with the current integer `version` and exact `confirmSku`. The session and CSRF token are required. The server returns 409 for an active, changed or referenced product and 404 for an unknown product in the current tenant. Successful removal frees the SKU and appends an audit event atomically. Historical audit data and backups remain. PostgreSQL installations must apply migration 0046 and reapply the runtime grants.

## Product and lot handling markers

Read `markers` and `markerVersion` on each inventory row and each item in its `lots` array. Use `PUT /api/v1/products/{productId}/handling` with a signed-in session and CSRF token. The actor needs `catalog.manage` and edit access at every warehouse because a lot can span locations. To mark only a lot, include its inventory ID.

```json
{"lotId":"example-lot-id","markerVersion":1,"markers":["fragile","corrosive"]}
```

Omitting `lotId` sets product markers. Each request replaces the complete set on its target. Allowed codes are `fragile`, `corrosive` and `radioactive`. An empty list clears the target. A stale revision returns 409. Reload and review the current markers before retrying. Actual changes append one audit entry with both states. The markers are informational. They do not enforce transport or storage rules.

[Python client and examples](../clients/python/README.md) · Includes login with optional OTP, inventory, orders and idempotent receiving.

Signed-in users can read `GET /api/v1/help?locale=de` or `?locale=en` (default). Each topic includes its ID, title, keywords, audience, role eligibility and either instructions or guidance for requesting access. The client searches this response locally. Warehouse permissions are checked again by the relevant business operation.

[Generated OpenAPI 3.1 request contract](openapi.json) · Regenerate with `pnpm docs:api`. The catalog lists explicitly registered operations, path and query parameters, JSON bodies, session and CSRF requirements and idempotency headers. Role lists in `x-squirrel-roles` represent the initial access check. Handlers also check tenant, warehouse, ownership and workflow state. Response schemas are incomplete. Implicit HEAD routes are excluded.

**Version:** /api/v1  
**Status:** Implemented local-demo surface. Every API response is marked no-store. WMS and account-management routes require a local session; the process must remain bound to localhost.

Most endpoints use JSON. Report exports may return CSV. Check the endpoint-specific status and response before treating a change as committed. Errors use this shape:

    { "error": { "code": "ERROR_CODE", "message": "Safe description", "correlationId": "..." } }

## Releasing connector runs after a restore

After recovery, Squirrel holds pending and in-flight connector runs in the dead-letter queue. Administrators can find them via `GET /api/v1/bridge/connector-runs/dead-letters` with `lastErrorCode` set to `RESTORE_REVIEW`. Check the destination first. Leave an already applied or uncertain operation on hold.

To release one verified run, send `POST /api/v1/bridge/connector-runs/dead-letters/{runId}/replay` with the current session's CSRF token and `X-Squirrel-Generation` header. The request body must contain a reason and the explicit confirmation.

```json
{"reason":"Verified that the destination has no matching receipt","confirmedNotApplied":true}
```

An outdated generation returns HTTP 409 `OFFLINE_GENERATION_CHANGED`. A reason alone returns HTTP 409 `RESTORE_REVIEW_REQUIRED` for a held run. A successful replay records the acknowledgment in the audit history and requeues the original run with its original idempotency key. A repeat while pending returns HTTP 409. This check relies on the administrator's verification of the external system.

## Authentication and sessions

After a workspace reset or recovery, login, bootstrap and `GET /api/v1/auth/me` include `user.generation`. A missing value means zero. Bind cached data, encryption keys and offline actions to the tenant, user ID **and original generation**. For inventory counts, picking, purchase receipts and putaway completion send that generation as the decimal `X-Squirrel-Generation` header. Omission means zero. On HTTP 409 `OFFLINE_GENERATION_CHANGED`, stop synchronization and discard the obsolete queue. Never relabel a queued action with a newer generation. Recheck the physical stock before recording a fresh action.

When `GET /api/v1/auth/status` reports `resetSetupRequired: true`, send the operator's 64-character lowercase hexadecimal one-time code in `bootstrapToken` on the bootstrap request. The original installation token cannot reopen a reset tenant. Codes expire after 15 minutes. A missing, expired or incorrect code can return `RESET_SETUP_CODE_INVALID`. Sample data defaults to off for this flow.

The reset preview reports `outstanding` per table. This value counts active or unresolved records, including failed deliveries awaiting review. A null value means the table has no configured status filter. Do not sum these values across tables because an order and a task may describe the same work.

The following endpoints require an active administrator session. Every POST request also requires the session's CSRF header. The server derives the tenant and user from the session. The maintenance service defaults to backup verification only.

- `GET /api/v1/admin/workspace/reset-preview` returns the workspace name, tenant ID, status, counts, `previewId` and `canReset: false`. The ID covers the session, workspace generation, name and displayed counts. A schema mismatch returns `schema_review_required`, an empty list and a null ID.
- `POST /api/v1/admin/workspace/reset-authorize` accepts `previewId`, `currentPassword` and, for an enrolled account, a fresh six-digit `otp`. Success returns `proof`, `expiresAt` and `canReset: false`. The proof expires after five minutes or at session expiry, whichever comes first. A new proof replaces the previous one in that session. Keep it in memory only. Never include it in URLs or logs. A stale preview returns 409. Refresh the preview after a failed attempt because rate-limit records can change the counts. Invalid credentials return 403 and repeated failures return 429.
- `POST /api/v1/admin/workspace/reset-prepare` accepts only `proof`. When the preview includes `canPrepare: true`, the local maintenance service can create and verify an encrypted workspace archive. Success returns `operationId`, logical SHA-256 `digest`, `records`, `preparedAt`, `expiresAt` and `canReset`. Only an explicitly enabled SQLite or PostgreSQL operator service can return `canReset: true`. Retrying the same live proof returns the original receipt after verifying the archive again. It does not refresh the original snapshot. A stale preview, invalid confirmation or unresolved activity returns 409. Disabled or unavailable maintenance and failed backup checks return 503.
- `POST /api/v1/admin/workspace/reset-cancel` accepts `proof`. Only the issuing session can cancel it. Success returns `cancelled: true`. An expired, replaced or already consumed proof returns 409. Cancellation retains existing backups.

- `POST /api/v1/admin/workspace/reset-commit` is the final destructive confirmation. Submit the same `proof`, the verified receipt's `operationId` and `digest`, the exact workspace ID as `typedTenant`, and `acceptLoss: true`. The service rechecks the grant, backup and full snapshot. Success returns `completed: true`, the operation ID and the new generation. All sessions become invalid, including the caller's. After a lost response check the operation with the operator before taking further action.

The [reset plan](workspace-reset.md) distinguishes the identity check from maintenance, recovery verification and final confirmation.

For an eligible first setup, the optional `sampleData` boolean selects one warehouse with five locations, four products, eight opening movements, a customer and a reserved order. An omitted flag follows `sampleDataDefault` from the status response. The fresh SQLite demo defaults to true. PostgreSQL defaults to false. A false value never clears records. A true value on an ineligible workspace returns 409. Repeating bootstrap after account creation also returns 409. The server commits the sample rows, first admin and setup audit together, including when it requires authenticator enrollment.

The sign-in screen calls GET /api/v1/auth/status. It may pass `tenantId` to select a tenant; without it, the API uses `SQUIRREL_TENANT_ID` or the seeded demo tenant. The response includes `bootstrapRequired` and the boolean `bootstrapTokenRequired`; it never returns the token. If bootstrap is required, create the first admin using POST /api/v1/auth/bootstrap with the same optional `tenantId`. Native local setup requires both a loopback Host (`localhost`, `127.0.0.1`, or `::1`) and a loopback socket peer; a forged Host header is not sufficient. Do not expose native mode through a reverse proxy that rewrites Host to localhost: the API sees the proxy's socket peer. Proxy deployments must use container mode with an operator token, keep the container port private, send `Host: localhost` upstream, and allowlist the browser's public Origin. In Docker/container mode, configure `SQUIRREL_BOOTSTRAP_TOKEN` with at least 32 characters and send it as `bootstrapToken` in the request body. The API remains available for health checks when the token is absent, but bootstrap fails closed. Bootstrap is rejected on configured/exposed hostnames; use the operator-controlled tenant provisioning flow for managed onboarding. The endpoint is public only while that tenant has no users; the check and account creation run in one transaction. Passwords must be at least 12 characters. There are no default credentials. Unknown tenant IDs return 404.

Authentication routes:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/v1/auth/status | Public. Accepts optional `tenantId` and reports whether first-admin setup and a token are required. When eligible, the response includes boolean `sampleDataDefault`. Omit the checkbox when the field is absent. |
| POST | /api/v1/auth/bootstrap | One-time first-admin setup for optional `tenantId`. Requires `bootstrapToken` when configured. Optional boolean `sampleData` overrides the advertised default. Returns a session or a 202 authenticator enrollment challenge. |
| POST | /api/v1/auth/login | Accepts username, password, optional tenantId, otp and enrollmentProof. A 202 enrollment response does not establish a session. |
| POST | /api/v1/auth/qr/start | Public. All QR actions require HTTPS, a configured trusted HTTPS proxy or a loopback host and socket peer. Otherwise they return 403 QR_HTTPS_REQUIRED and status hides the QR option. Accepts tenantId. Returns id, six-digit code and expiresIn (90 seconds). Sets a challenge-specific HttpOnly SameSite=Strict cookie scoped to /api/v1/auth/qr and retires earlier pairings presented by that browser. Only the id belongs in the QR fragment. |
| GET, PUT | /api/v1/admin/qr-login | Administrators only. GET returns enabled and revision. PUT requires both fields and CSRF. A stale revision returns 409. Disabling blocks new pairings and invalidates pending approvals across the workspace, including after re-enabling. Password sign-in and existing sessions are unaffected. |
| POST | /api/v1/auth/qr/inspect | Signed-in phone with CSRF. Accepts id and returns the desktop browser label for the same tenant. The label is informational. |
| POST | /api/v1/auth/qr/approve | Signed-in phone with CSRF. Accepts id and the six digits entered by the user. An incorrect six-digit code invalidates the challenge. |
| POST | /api/v1/auth/qr/desktop | Requires the initiating browser's QR cookie, id and action. Use poll to check for approval, cancel to invalidate, or finish once to start a new session after confirming the username. Poll once per second. Each challenge starts with five polls and regains one per second up to five. Excess polls return 429 without blocking cancel or finish. The approving session must still be active. A missing, spent or expired challenge returns 410. Cancel and consumed attempts expire the pairing cookie. Use a cookie jar that processes every Set-Cookie header, including the separate session cookie on success. |
| GET | /api/v1/auth/me | Returns the signed-in user, tenant ID, CSRF token and original ISO 8601 session deadline in `expiresAt`. Reading the session does not extend it. |
| POST | /api/v1/auth/logout | Revokes the current session and clears its cookie. |
| POST | /api/v1/auth/password | Changes the signed-in user's password after verifying the current password; revokes all old sessions and returns a replacement session. |

Bootstrap request:

    {
      "tenantId": "demo-leafypaw",
      "username": "admin",
      "displayName": "Warehouse Admin",
      "password": "choose-at-least-12-characters",
      "bootstrapToken": "${SQUIRREL_BOOTSTRAP_TOKEN}"
    }

Login request:

    { "tenantId": "demo-leafypaw", "username": "admin", "password": "your-password" }

An HTTPS entry in `SQUIRREL_ALLOWED_ORIGINS` forces Secure cookies for the entire instance, including session renewal and logout. Use HTTPS consistently for that instance. The local HTTP demo uses the default loopback configuration.

On successful bootstrap or login, the API sets an opaque squirrel_session cookie. The session is bound to the selected tenant, so one API process can serve multiple local tenants. It is HttpOnly, SameSite=Strict, scoped to /api/v1 and expires after 12 hours. The server stores only a SHA-256 hash of the session token. Secure is added when HTTPS is used; local HTTP development omits it. If HTTPS terminates at a reverse proxy before the API, set `SQUIRREL_SECURE_COOKIES=true` so both session and clearing cookies retain Secure. The API does not infer public HTTPS from forwarded headers. The response includes a CSRF token. Send that token in X-CSRF-Token on every POST, PUT, PATCH or DELETE request using the session, including logout.

Every API request must use a Host hostname from `SQUIRREL_ALLOWED_HOSTS`; by default this is limited to `localhost`, `127.0.0.1` and `::1`. When a request includes Origin, its scheme and authority must match the request or the exact origin must be listed in `SQUIRREL_ALLOWED_ORIGINS`. Neither setting trusts forwarded headers or enables CORS.

POST /api/v1/auth/password requires the session CSRF token and a body with `currentPassword` and `newPassword`; new passwords must be 12–128 characters and cannot equal the current password. The server verifies the current password, updates the password hash and revokes every existing session in one tenant transaction, then creates a replacement session for the current browser. Passwords and hashes are never written to audit details. If another password update wins the race, the request returns 409 and the user must sign in again.

Five failed sign-ins for an account/network pair within 15 minutes cause further attempts to receive 429 LOGIN_RATE_LIMITED. Failure windows are stored in the local SQLite database using hashed account-plus-network and network keys, survive API restarts, and clear after a successful sign-in. This is a local-demo control, not a distributed production limiter. Existing and unknown usernames receive the same 401 AUTH_FAILED response.

## Tenant provisioning

Tenant provisioning is disabled unless the operator sets `SQUIRREL_TENANT_PROVISIONER_IDS` to a comma-separated list of existing source tenant IDs. An admin in an allowlisted tenant can check GET /api/v1/admin/tenants/provisioning and create a tenant with POST /api/v1/admin/tenants. The creation transaction inserts the tenant, its first admin, initial module state, dashboard state and audit/outbox events together. The new admin then signs in with the created tenant ID. This is an optional local SQLite setup flow; PostgreSQL/RLS and production multi-tenant operations remain out of scope.

The create request requires `tenantId`, `name`, `adminUsername`, `adminDisplayName` and a 12-character-minimum `adminPassword`. Optional `locale` accepts `de` or `en`; `timezone` must be a valid IANA time zone.

## Roles

The API checks permissions on the server for every mapped route. An unmapped route is denied by default.

| Role | Current demo permissions |
| --- | --- |
| admin | All mapped demo routes; can list, create and manage users, and activate or deactivate local modules for the tenant. |
| warehouse_manager | Read dashboard, stock, orders, suppliers, purchase orders, quality inspections and putaway tasks; write stock and orders; manage products, locations, suppliers, purchase orders and quality decisions; assign warehouse pick tasks; confirm picks and ship picked quantities; list accounts sharing a viewable warehouse, with only those shared grants shown. |
| operator | Read and write stock and orders; receive goods, list quality inspections and putaway tasks, complete putaway tasks, claim an unassigned pick task or confirm one assigned to them, and ship picked quantities. Cannot record quality decisions or assign other users. |
| viewer | Read dashboard, stock and orders, including permitted module views. |

Module data requests also need the `module.invoke` route permission and the specific read permission declared by the action. The module runtime enforces both checks. Current modules expose read-only data only.

## Catalog and locations

`GET /api/v1/catalog` includes `productNamePolicy` with `allowDuplicates` (default true) and an opaque `revision`. Workspace admins can send both fields to `PUT /api/v1/admin/product-names` with the latest revision and a CSRF token. A stale revision returns 409. Changes are audited.

With duplicates disabled, creates and renames return 409 `PRODUCT_NAME_EXISTS` for a match within the workspace, including archived products. Comparison uses Unicode NFKC, trimmed and collapsed whitespace and uppercase. Existing names can remain unchanged. Import preview flags matches against the catalog and earlier rows. Commit rejects the entire conflicting batch with 422.

Admins and warehouse managers can access `GET /api/v1/catalog`, `GET/POST /api/v1/warehouses`, `POST /api/v1/products`, `PATCH /api/v1/products/{productId}`, `POST /api/v1/locations` and `PATCH /api/v1/locations/{locationId}`. The API checks `catalog.manage` or `locations.manage`; operators and viewers cannot use management routes. Writes are transaction-scoped and audited; product/location edits are version-checked. A stale `version` returns `409 CATALOG_VERSION_CONFLICT`.

Product creation requires `sku`, `name`, `category`, `uom` and a decimal `reorderPoint` string with up to three fractional digits. Optional `safetyStock` uses the same format, defaults to `0`, and raises the replenishment trigger without reserving stock from orders. Optional `maxStock` sets a refill target and must be at least `reorderPoint + safetyStock`; leave it unset for the existing combined target. A suggestion is made only when projected supply falls below that trigger, then it proposes enough stock to reach the configured maximum. Optional `barcode` is a scan value up to 80 characters and is unique per tenant; surrounding whitespace is trimmed, while case and leading zeroes are preserved. Optional `unitVolumeCm3` is a positive whole number measuring the volume of one `uom` unit in cubic centimetres. Optional financial configuration uses `salePrice` as a decimal string and `taxRateBps` as an integer from 0 to 10000 (basis points); both must be set together. The current tenant base currency defaults to EUR. Prices are stored as integer minor units. SKU and UOM are immutable afterward; `tags` is an optional array of up to 20 values (1–40 characters each), normalized with NFKC and trimming, and de-duplicated case-insensitively. Tags reject commas, pipes and control characters. PATCH accepts `version`, `name`, `category`, `tags`, `reorderPoint`, `safetyStock`, `maxStock`, `barcode`, `unitVolumeCm3`, `salePrice`, `taxRateBps` and/or `active`; omit tags to preserve them or send `tags: []` to clear them. Send `maxStock: null`, `barcode: null`, `unitVolumeCm3: null`, and both financial fields as null to clear those settings. A product with remaining stock cannot be deactivated. Unit volume cannot be cleared or increased if that would make any capacity-controlled bin invalid. For example:

    { "version": 1, "name": "Fern mix", "reorderPoint": "2.5", "safetyStock": "1", "maxStock": "20", "barcode": "04012345678901", "unitVolumeCm3": 420, "salePrice": "19.99", "taxRateBps": 1900 }

`POST /api/v1/products` also accepts `trackingMode`: `none`, `lot` (the default) or `serial`. It is immutable after creation. Product rotationPolicy accepts fefo (the default), fifo or lifo and can be changed through PATCH. FEFO allocates by earliest expiry with unknown expiry last, FIFO by the lot's initial receipt time, and LIFO by the newest initial receipt time. Expired stock remains ineligible under every policy. A reservation keeps its selected lots and sequence if the product policy changes later. The web UI supports selecting a tracking mode and entering serial identities for receipts, quality inspection, putaway, explicit serial-number transfers, cycle counts, orders, picks and customer returns. FEFO reservation, exact serial pick/shipment links and returns into pending quality inspection preserve unit identity. Approved counts can register new or previously counted-out identities; count gains receive accepted quality evidence as part of the approval. The read-only recall trace below uses those lot and movement links for operational evidence.

### Bridge product transfer

The first local Bridge slice imports and exports product master data through the Catalog UI and API. It does not update existing products: an existing SKU or barcode, including one on an inactive product, is a row conflict. A preview is read-only. Commit is all-or-nothing, audited per product and requires an `Idempotency-Key` plus the session's `X-CSRF-Token`.

Both `POST /api/v1/bridge/products/import/preview` and `POST /api/v1/bridge/products/import` accept a JSON body containing `format` (`csv` or `json`) and `content` (the complete source file as a string). Files are limited to 120,000 characters and 500 product rows. CSV uses a header row with required `sku`, `name`, `category`, `uom`, and `reorderPoint` columns; `safetyStock`, `maxStock`, `barcode`, `tags` and `unitVolumeCm3` are optional. CSV stores tags as a pipe-separated cell (for example `fragile|keep dry`); JSON stores them as a string array. Header matching ignores case, spaces, underscores and hyphens. JSON content is an array of product objects with those same field names. Product field rules match product creation for the fields supported by this transfer shape; sale price and tax rate are not currently imported or exported and can be set in catalog management. Unknown columns/fields, malformed quoting/JSON, duplicate rows and catalog conflicts are returned with row/field issues.

Example preview request:

    {
      "format": "csv",
      "content": "sku,name,category,uom,reorderPoint,safetyStock,maxStock,barcode,tags,unitVolumeCm3\nFERN-01,Fern mix,Plants,pcs,2.5,1,20,04012345678901,fragile|keep dry,420\n"
    }

The preview returns `valid`, row counts, file issues and per-row `valid`/`issues`. Commit uses the same body. It returns created products and their count; a retry with the same idempotency key and payload returns the original result and `Idempotency-Replayed: true`. Reusing that key for another operation or payload returns `409 IDEMPOTENCY_KEY_REUSED`. If the catalog changes after preview, commit is rejected and the conflicting rows must be reviewed again. Admins can import directly; warehouse managers need edit access to every warehouse because the product catalog is shared.

`GET /api/v1/bridge/products/export?format=csv` and `?format=json` export up to 5,000 active products in the same field shape, including safety stock and product tags. The endpoint uses the signed-in tenant and `stock.read` permission. CSV output uses CRLF and quotes/escapes fields; strings beginning with spreadsheet formula markers are prefixed with an apostrophe to reduce formula-injection risk. The preview and export endpoints do not create audit records; successful product imports are recorded in the catalog audit trail.

Direct receipt and purchase-order receipt requests accept an optional `barcode` scan. If the selected product has a configured barcode, the scan is required and must match exactly after surrounding whitespace is trimmed; missing and mismatched scans fail before any stock or purchase-order change (`BARCODE_REQUIRED`, `BARCODE_MISMATCH`). Supplying a scan for a product without a configured barcode returns `BARCODE_NOT_CONFIGURED`.

Location identity is checked against the selected active leaf's immutable `code` before stock operations. Direct/PO receipts require the destination `locationScanCode`; transfers and putaway require `sourceLocationScanCode` and destination `locationScanCode`; cycle counts require the counted location's `locationScanCode`; QC inspect/release require `sourceLocationScanCode` and require `locationScanCode` when stock moves; picks require `locationScans` for every source location used and the shipping staging location. Codes are trimmed and compared exactly inside the inventory transaction. A missing scan returns `400 LOCATION_SCAN_REQUIRED`; a mismatch returns `409 LOCATION_SCAN_MISMATCH`. Verified codes are included in movement/QC audit details. This uses the location `code` as the scan value; GS1 parsing, camera/mobile scanner integration, PostgreSQL and production concurrency are not covered. Browser fields support keyboard-wedge scanners.

Create a warehouse with `{ "code": "WH-NORTH", "name": "North warehouse", "timezone": "Europe/Berlin" }`. Warehouse codes are unique per tenant and timezones must be valid IANA names. Location creation requires `code`, `name` and a `kind`: operational kinds are `receiving`, `storage`, `pick-face`, `shipping` and `quarantine`; structural kinds are `zone`, `aisle` and `rack`. Optional `capacityCm3` sets a positive whole-number cubic-centimetre limit on an operational leaf. Optional `warehouseId` assigns a top-level location to a warehouse; if omitted, the tenant's first warehouse is used. Optional `parentId` nests it beneath an existing location, inheriting that parent's warehouse. Reparenting uses `PATCH` with `version` and `parentId` (a location ID or null); send `capacityCm3: null` to remove a limit. Code and type remain fixed. Catalog locations include `warehouseId`, `warehouseCode`, `parentId`, a code-based `path`, `depth`, `hasChildren`, and `capacityCm3`; `GET /api/v1/locations` returns only active operational leaves.

Only active, stock-free and unlimited `storage`, `pick-face`, `quarantine`, `zone`, `aisle` or `rack` locations can contain children. A parent and child must belong to the same warehouse. Self/descendant cycles, a parent with stock, and deactivation of a location with active children are rejected. Only active operational leaves can receive or move stock, and a location with stock cannot be deactivated. At least one active receiving and shipping location must remain per tenant. When a destination has a capacity limit, every stocked product needs `unitVolumeCm3`; inbound movements are rejected if the projected volume exceeds the limit. The current model is volume-only and does not include weight, shape, stacking, safety margins or handling compatibility.

## Dashboard layouts

Every signed-in role can read the currently published shared overview layout with `GET /api/v1/dashboard/layout`. Editing is admin-only and uses the `dashboard.manage` permission. Writes require `expectedVersion`; a stale version returns `409 LAYOUT_VERSION_CONFLICT`. Schema v2 validates visual module IDs, per-module config, unique widget IDs and non-overlap independently on desktop (12 columns), tablet (8) and mobile (4). Missing tablet/mobile placements use deterministic full-width stacking.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/v1/dashboard/layout | Current layout, or the safe default at version 0. |
| GET | /api/v1/dashboard/layout/editor | Admin-only current version, published layout and current draft. |
| PUT | /api/v1/dashboard/layout | Admin-only save; creates the next immutable draft revision. |
| POST | /api/v1/dashboard/layout/publish | Admin-only publish of the current draft; creates a published revision and clears the draft pointer. |
| GET | /api/v1/dashboard/layout/history | Admin-only metadata for the latest 20 draft and published revisions. |
| POST | /api/v1/dashboard/layout/restore/{revisionId} | Admin-only restore of a published revision into a new draft. |

Save request:

    {
      "expectedVersion": 0,
      "layout": {
        "schemaVersion": 2,
        "pageId": "overview",
        "widgets": []
      }
    }

The server retains the latest 50 revisions per tenant and verifies their content hashes when reading. A draft does not affect the published dashboard until `/publish` succeeds. Publish requires `expectedVersion` and `draftRevisionId`; restoring only accepts a published revision and creates a draft that can be reviewed and published separately. Studio uses keyboard-operable move/resize controls and lets admins select desktop, tablet or mobile geometry and preview the selected size. Per-user/role layouts, drag-and-drop, undo/redo and themes are not implemented.

POST /api/v1/users is admin-only. Its JSON body requires username, displayName, password and role. The password must be at least 12 characters. Supported role values are admin, warehouse_manager, operator and viewer. Optional `warehouseGrants` is an array of `{ "warehouseId": "...", "accessLevel": "view" | "edit" }`; an omitted or empty array gives a new non-admin no warehouse access. GET /api/v1/users returns the full roster to admins. A warehouse manager sees only accounts sharing a warehouse they can view, and only the grants for those shared warehouses. Password hashes are never returned.

PATCH /api/v1/users/{userId} is admin-only and accepts one or more of displayName, role, active and `warehouseGrants`. Replacing warehouse grants is atomic with the account audit record and revokes existing sessions for non-admin accounts. An admin cannot change their own role or deactivate their own account.

POST /api/v1/users/{userId}/password-reset is admin-only and accepts a JSON body with a `newPassword` field containing 12–128 characters. It resets an account in the active tenant, revokes all of that user's sessions and writes an audit event without credential material. Admins cannot use this endpoint on their own account; they must use POST /api/v1/auth/password with their current password. Account recovery is local and admin-managed; no email reset or invitation flow is configured.

Warehouse access is separate from the built-in role: the role must permit the action, and a non-admin must also hold view or edit for the relevant warehouse. Edit includes read access. Warehouse, location, inventory, order, purchase-order, advance-shipment-notice, quality-inspection, putaway, movement, dashboard and Brain inventory reads are filtered to assigned warehouses. Stock and location mutations check the affected warehouse server-side; receiving, transfers and putaway check each involved location. Product and supplier records are tenant-wide shared catalogs, so changing them requires edit access to every warehouse. Admins retain full tenant warehouse access. Existing local accounts are backfilled to preserve their prior role-level access; newly created non-admin accounts start with no warehouse grants. This is implemented for the SQLite local profile and is not PostgreSQL RLS or multi-tenant isolation evidence.

## Warehouse access requests

Users can request view or edit access through the routes below; a user with view can request an upgrade to edit. A warehouse_manager can decide requests only for warehouses where that account has an edit grant. Admins can decide all requests. A requester cannot decide their own request, and denials require a reason. Approval, grant update, affected-session revocation and audit/outbox write share one SQLite transaction. The warehouse directory route exposes only each warehouse's ID, code and name so an unassigned user can choose where to request access; it does not expose stock or locations.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/v1/warehouse-access-requests | Own request history and pending requests the signed-in user may review. |
| GET | /api/v1/warehouse-access-requests/warehouses | Minimal warehouse directory for the access-request form. |
| POST | /api/v1/warehouse-access-requests | Request access with warehouseId, accessLevel and optional note. |
| POST | /api/v1/warehouse-access-requests/{requestId}/decision | Approve or deny a request; denial requires a reason. |

## Read endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/v1/health | Public liveness/readiness status only. |
| GET | /api/v1/dashboard | Warehouse-scoped inventory KPIs, customers with order history, open orders, open purchase orders, pending quality checks, accessible warehouse count, recent movements, inventory rows and deterministic reorder-point suggestions. A suggestion includes the preferred (or sole active) supplier and pack/minimum-rounded order quantity where unambiguous. Callers without procurement permission receive no supplier ID or supplier SKU; supplier costs are never returned. Customer counts use stable customer records linked to orders. |
| GET | /api/v1/dashboard/layout | Current shared overview module layout. |
| GET | /api/v1/catalog | Admin/warehouse-manager view of all products and locations, including inactive records and edit versions. |
| GET | /api/v1/warehouses | Warehouses in the signed-in user's tenant. |
| POST | /api/v1/warehouses | Admin/warehouse-manager creation of a warehouse with code, name and IANA timezone. |
| GET | /api/v1/products | Active products available to operational workflows. |
| GET | /api/v1/products/{productId}/suppliers | Admin, warehouse manager | List the active and inactive linked supplier offers for one product. Requires catalog and procurement permissions. |
| PUT | /api/v1/products/{productId}/suppliers | Admin, warehouse manager with edit access to every warehouse | Replace a product's offers using `{ expectedVersion, suppliers }`. Supports at most 20 active supplier links and one preferred offer; an empty list removes all links. Requires catalog and procurement permissions, all-warehouse edit access, and the product's current version. |
| GET | /api/v1/customers | Customer records available to customer-order workflows, including inactive records for management. Order writers with an editable warehouse can search tenant-wide customer names; read-only users see names only for customers with an order in a warehouse they can view. Non-admin contact/address fields are returned only when the customer has an order in a warehouse the caller can edit. |
| GET | /api/v1/locations | Active warehouse locations available to operational workflows. |
| GET | /api/v1/quality-inspections | Latest 100 visible receipt and customer-return inspections, or a filtered page. |
| GET | /api/v1/putaway-tasks | Latest 100 visible putaway tasks, open first, or a filtered page. |
| GET | /api/v1/inventory | Aggregate quantity and per-lot balances by product and location. Each lot includes an optimistic `version`; pending inspection, expired and quarantined quantities are excluded from availability. |
| GET | /api/v1/cycle-count-adjustments | Latest 200 count observations and decisions, scoped to warehouses where the user has view access. |
| GET | /api/v1/orders | Orders with warehouse identity and requested, reserved, backordered, picked, packable and shipped quantities, current pick sources/staging location, shipped lot allocations, package snapshots and configured price/tax snapshots with calculated totals when every line is configured. |
| GET | /api/v1/warehouses/{warehouseId}/pick-assignees | Admin/warehouse-manager list of active pick-capable accounts with edit access to that warehouse. |
| PATCH | /api/v1/orders/{orderId}/pick-task | Admin/warehouse-manager assignment or unassignment, with optimistic `expectedVersion`. |
| GET | /api/v1/movements | Up to 100 newest stock movements, including batch code and expiry when known. |
| GET | /api/v1/reports/movements | Ledger-backed daily movement count and quantity totals by movement type and product unit. Requires inclusive `from` and `to` UTC calendar dates (`YYYY-MM-DD`); optional `warehouseId` scopes the report. The maximum range is 366 calendar days. Tenant and warehouse view permissions are enforced; movements spanning warehouses are included only when the user can view both ends. |
| GET | /api/v1/reports/movements/export | CSV with the exact daily aggregate rows returned by the report endpoint, including unit; accepts the same filters and permissions. |
| GET | /api/v1/reports/capacity | Current known cm³ occupancy by active, capacity-limited operational leaf location. Optional `warehouseId` filter; tenants and warehouse view access are enforced. |
| GET | /api/v1/reports/capacity/export | CSV snapshot with the same warehouse filter and access scope. |
| GET | /api/v1/reports/recall-trace | Read-only lot (`sku` + `lotCode`) or exact-serial (`serialNumber`, optional `sku` to disambiguate duplicate codes) trace. Optional `cursor` and `limit` (default 50, maximum 100). Requires `stock.read`; tenant and warehouse visibility are applied before stock/event pagination. |
| GET | /api/v1/modules | Installed local module descriptors visible to a stock reader. |
| PATCH | /api/v1/modules/{moduleId}/lifecycle | Admin-only module enable/disable; requires the current `expectedVersion`. |
| GET | /api/v1/modules/{moduleId}/data | Render data for an available visual module after route and action permission checks. |

Each inventory row includes `lots`, an array containing `id`, `lotCode`, `expiryDate` (nullable), `onHand`, `reserved`, `version`, `pendingInspection`, `available` and `expired`. Use that lot's `version` as `expectedBalanceVersion` when submitting a cycle count. The row-level `available` quantity is zero outside storage and pick-face locations; pending, expired and quarantined stock is excluded. Legacy stock imported by startup migration is labeled `LEGACY-UNTRACKED` with no known expiry.

`GET /api/v1/reports/capacity` returns only active operational leaf locations with a configured `capacityCm3`, scoped to warehouses the caller can view. The response includes a `summary` and per-location rows with decimal-string `capacityCm3`, `knownOccupiedCm3`, `knownUtilizationPercent`, `knownRemainingMaxCm3`, `status` and `unknownItems` (SKU, name, on-hand quantity and unit). `status` is `complete`, `unknown_volume` or `over_capacity`; known utilization is a lower bound when unmeasured stock exists. Unknown product volume is never counted as zero, and maximum remaining volume is not guaranteed free space when such stock exists. The report describes current balances only; it does not provide historical capacity trends. The CSV export returns the same snapshot rows and accepts the same optional `warehouseId` filter.

`GET /api/v1/reports/recall-trace` accepts either `sku` plus `lotCode`, or `serialNumber` with an optional `sku`. A serial code reused by multiple products returns `409 AMBIGUOUS_RECALL_TRACE_SERIAL` unless `sku` identifies the product; ambiguity is checked only among serials with movement evidence visible to the caller. `cursor` is opaque, bound to the tenant, search target and current warehouse-view scope, and should be reused only with the same search; mismatches return `400 INVALID_RECALL_TRACE_CURSOR`. `limit` is 1–100. The response includes the product/lot snapshot and current **lot** balances by viewable location, plus exact-serial disposition when selected. Lot-wide balances remain lot-wide during an exact-serial search; the serial disposition is separate. `available` is non-expired stock in storage and pick-face locations after reservations and pending inspection are deducted. Newest-first movement events include receipt purchase-order/supplier, shipment customer, return and quality references where recorded. Transfers appear only when the caller can view both warehouses; other events appear when at least one endpoint is viewable. Event pagination is keyset-based and warehouse predicates run in SQL before `LIMIT`. The endpoint does not export CSV, place recall/quality holds, notify customers or certify regulatory-grade genealogy. Direct receipts without a purchase order have no supplier provenance to show.

All read endpoints except health and auth/status require a session. Protected API data is not cached by browsers.

The movement report reads confirmed `inventory_movements` entries directly. Quantities are grouped by product unit so unlike units are never added together. Each transfer counts once with its recorded quantity, including when a single visible warehouse is selected. Date boundaries are UTC, and the end date is inclusive. The JSON response contains `from`, `to`, `daily` rows (`date`, `kind`, `uom`, `movementCount`, `quantity`) and `byKind` totals with the same unit-aware fields. CSV quotes fields, doubles embedded quotes and protects spreadsheet formula markers. Finance, valuation, tax, invoice and accounting exports are not included. The API suite covers range inclusivity, invalid and overlong dates, warehouse access, unit separation and matching formula-safe CSV output.

The local module runtime loads declarative packages from the server's `modules/` directory. `GET /api/v1/modules` returns each installed descriptor with `enabled`, `lifecycleState`, `stateVersion`, `recordedVersion`, `inUse` and `requiredByEnabledModule`. The first registry initialization enables the packages already present. A package added later remains disabled until an admin enables it. A package version change disables the tenant's module; it cannot be enabled again until configuration migrations are supported.

`PATCH /api/v1/modules/{moduleId}/lifecycle` accepts `{ "enabled": true, "expectedVersion": 1 }`. It returns the updated descriptor and lifecycle state. A stale state version returns `409 MODULE_STATE_CONFLICT`. Enabling a dependent without its required module returns `409 MODULE_DEPENDENCY_DISABLED`; disabling a module needed by another enabled module returns `409 MODULE_REQUIRED_BY_ENABLED_MODULE`. A module referenced by the published dashboard or its draft returns `409 MODULE_IN_USE` until removed. A changed package version returns `409 MODULE_VERSION_MIGRATION_REQUIRED` on enable until module configuration migrations are supported. Saving, publishing or restoring a layout that references a disabled module returns `409 MODULE_NOT_ENABLED`. Changes and the actor are recorded in the audit/outbox transaction.

`GET /api/v1/modules/{moduleId}/data` invokes the visual module's declared read action through a host-allowlisted command, validates its output schema, checks tenant activation plus route/action permissions, and records the render invocation in the audit log. A disabled module returns `403 MODULE_NOT_ENABLED`; an unknown package returns `404 MODULE_NOT_FOUND`. The current allowlist contains a warehouse summary action. Packages are still provisioned from the local filesystem; archive installation, signatures, module-owned migrations, explicit tenant capability grants, connectors and mutation actions are not implemented.

## Inventory projection maintenance (local SQLite demo)

`POST /api/v1/admin/inventory/projections/rebuild` is restricted to the admin role. Send `{}` to preview: the route reports whether the source history is safe and how many aggregate and lot rows differ, without writing. To apply a safe repair, send `{ "apply": true, "confirmation": "REBUILD INVENTORY PROJECTIONS" }`. The service checks movement/lot, reservation/order-line and pick/reservation identity, rejects impossible movement endpoint shapes, movement endpoints that currently have child locations, negative or over-reserved ledger totals and any aggregate/lot mismatch, and then updates only derived `stock_balances` and `lot_balances`. Inactive leaf locations remain valid historical endpoints. Projection writes and the audit/outbox event share one `BEGIN IMMEDIATE` transaction; before commit it rebuilds the snapshot and requires zero mismatches. If the history is ambiguous or a write/audit/verification fails, the transaction is rolled back. The authoritative movement ledger is never edited. This endpoint exists only for the local SQLite profile; it does not operate on PostgreSQL or replace a production recovery procedure.

## WMS mutations

Each WMS posting request requires an Idempotency-Key containing 8–128 safe characters. Reusing the same key and payload returns the original response with Idempotency-Replayed: true. Reusing a key with a different action or payload returns 409 IDEMPOTENCY_KEY_REUSED. Requests also require X-CSRF-Token.

Quantity values are decimal strings with at most three fractional digits (for example, "2" or "0.375").

### Suppliers and purchase orders (local slice)

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | /api/v1/suppliers | Signed-in stock reader | List active suppliers in the local tenant. Admins see full contact details; other callers need `procurement.manage` and edit access to at least one warehouse. Other stock readers receive `null` for email and phone. |
| POST | /api/v1/suppliers | Admin, warehouse manager | Create a minimal supplier record (`name`, optional `email` and `phone`). Requires an idempotency key and returns 201. Duplicate normalized names return 409. |
| GET | /api/v1/purchase-orders | Signed-in stock reader | List purchase orders and their ordered, received and outstanding line quantities. |
| GET | /api/v1/advance-shipment-notices | Signed-in stock reader | List PO-linked notices, including immutable snapshots and status, only for warehouses where the user has view access. |
| GET | /api/v1/purchase-order-discrepancies | Signed-in stock reader | List discrepancy reports only for warehouses where the user has view access. |
| GET | /api/v1/warehouses/:warehouseId/reorder-schedule | Admin, warehouse manager with edit access | Returns the latest warehouse check or null. Entries show incoming quantities, supplier terms and eligibility. |
| PUT | /api/v1/warehouses/:warehouseId/reorder-schedule | Admin, warehouse manager with edit access | Send the latest `revision` (empty string initially), `intervalMinutes` from 1 to 43200 and a positive decimal `limit` in product units. This replaces the batch immediately. Zero minutes stops future checks. The worker skips missed intervals and starts a fresh batch on its next due check. |
| POST | /api/v1/warehouses/:warehouseId/reorder-schedule/reject | Admin, warehouse manager with edit access | Send `batchId` and `productId` to reject one pending entry for the current batch. A future check may propose it again. |
| POST | /api/v1/purchase-orders | Admin, warehouse manager | Create a purchase order with an active `supplierId`, optional `warehouseId`, optional calendar `expectedDate`, and 1–50 product/quantity lines. The selected warehouse must have an active receiving leaf. When a product has linked offers, its selected supplier must be linked and line quantity must meet the offer's minimum and order multiple. Supplier SKU, unit cost and currency are snapshotted on each new line. Requires an idempotency key and returns 201. Each product may appear once per order. For scheduled approval include `reorderApproval: {batchId, productId}`, warehouse, supplier and one matching line without a delivery date. A stale suggestion returns 409. Save the original key for retries. Approval and the purchase order commit together. No email or supplier transmission occurs. |
| POST | /api/v1/purchase-orders/{purchaseOrderId}/advance-shipment-notices | Admin or warehouse manager with edit access to the PO warehouse | Create an informational shipment notice with optional `expectedArrival`, optional `trackingReference`, 1–50 unique `{ purchaseOrderLineId, expectedQuantity }` lines, and optional `packages` (omitted or empty arrays both mean no package snapshot). Each package has a unique code, type (`pallet`, `carton`, `crate`, `bag`, `envelope`, `other`), optional parent package code, and up to 50 line/quantity contents. An ASN supports at most 100 packages, 1,000 package-line assignments and 8 hierarchy levels. When packages are supplied, every expected line quantity must be allocated exactly across leaf packages; containers with children cannot also hold contents. Each line must belong to this PO; cumulative expected quantities on non-cancelled notices cannot exceed the ordered quantity. Saves immutable order, supplier, warehouse, line and package snapshots. Requires an idempotency key and returns 201. |
| POST | /api/v1/advance-shipment-notices/{noticeId}/arrive | Admin or warehouse manager with edit access to the notice warehouse | Version-guard an `announced` → `arrived` transition using `{ expectedVersion }`. This records notice status only; it creates no stock movement, receipt row or received quantity. Requires an idempotency key and returns the notice. |
| POST | /api/v1/advance-shipment-notices/{noticeId}/cancel | Admin or warehouse manager with edit access to the notice warehouse | Version-guard an `announced` → `cancelled` transition using `{ expectedVersion, reason? }`. Only announced notices can be cancelled; the snapshot remains in history. Requires an idempotency key and returns the notice. |
| PATCH | /api/v1/purchase-orders/{purchaseOrderId} | Admin, warehouse manager with edit access to the current and selected warehouse | Replace order lines and optionally change supplier, warehouse and expected date. Requires `expectedVersion`, 1–50 unique products, and an idempotency key. A stale version returns 409. Received quantities cannot be reduced; received lines cannot be removed or reassigned; supplier and warehouse cannot change after a receipt. While a discrepancy is open, its line cannot be removed or reassigned and the PO supplier/warehouse cannot change. Resolved reports retain their original identity and warehouse scope after later PO edits. |
| POST | /api/v1/purchase-orders/{purchaseOrderId}/cancel | Admin, warehouse manager with edit access to the PO warehouse | Cancel an open or partially received purchase order using `{ expectedVersion }`. A stale version returns 409 and must be reviewed again. Received quantities and receipt history are retained; the remaining quantity is closed, and future receipts are rejected. Requires an idempotency key and returns the cancelled PO. |
| POST | /api/v1/purchase-orders/{purchaseOrderId}/lines/{lineId}/receive | User with stock-write permission | Post a full or partial receipt for one line into an active receiving leaf in the purchase order's warehouse. Requires a matching `locationScanCode`; a product barcode is also required and checked when configured. Serial products require one `serialNumbers` entry per whole unit. Requires an idempotency key and returns 201. The line cannot be received beyond its outstanding quantity. |
| POST | /api/v1/purchase-orders/{purchaseOrderId}/lines/{lineId}/discrepancies | User with stock-write permission and warehouse edit access | Record a shortage, overage, wrong item, damage, documentation issue or other exception against a PO line. The report snapshots order number, line number, SKU and warehouse identity, plus expected outstanding and reported quantity. It does not post stock or change the PO. Requires an idempotency key. |
| POST | /api/v1/purchase-orders/{purchaseOrderId}/discrepancies/{discrepancyId}/resolve | Admin or warehouse manager with warehouse edit access | Resolve an open report with its current `expectedVersion`, a `resolutionAction` (`supplier_credit`, `replacement`, `refund`, `no_action` or `other`), and a `resolutionNote`. The recorded supplier outcome is audited; it does not post stock, alter receipts or create accounting entries. Requires an idempotency key. |
| GET | /api/v1/quality-inspections | Signed-in stock reader | Without parameters returns the recent array. With `?page=1&openOnly=true&lotCode=LOT-1` returns `{page,hasMore,items}` with up to 25 rows, newest first. Only the positive page number is required in this mode. Exact lot and warehouse visibility filters apply before paging. Open includes pending, held and rejected quantities still present. |
| GET | /api/v1/putaway-tasks | Signed-in stock reader | Same paging and exact lot filters as inspections. Open tasks come first. Use `openOnly=true` to omit completed tasks. Refresh from page one when the task list changes during paging. |
| POST | /api/v1/putaway-tasks/{taskId}/complete | User with stock-write permission | Move a whole or partial task quantity to an allowed destination in the receipt warehouse. Serial tasks require the exact `serialNumbers` being moved. Requires matching source `sourceLocationScanCode` and destination `locationScanCode`, an idempotency key and returns 201. |
| POST | /api/v1/quality-inspections/{inspectionId}/inspect | Admin, warehouse manager | Split the pending receipt quantity into accepted, held and rejected quantities. Serial products require `acceptedSerialNumbers`, `heldSerialNumbers` and `rejectedSerialNumbers` that partition all pending serials. Requires a matching receiving source `sourceLocationScanCode`; held/rejected stock also requires an active quarantine destination and matching `locationScanCode`. |
| POST | /api/v1/quality-inspections/{inspectionId}/release | Admin, warehouse manager | Resolve all held quantity as accepted and/or rejected. Serial products require `acceptedSerialNumbers` and `rejectedSerialNumbers` that partition held serials. Requires a matching quarantine source `sourceLocationScanCode`; accepted quantity also requires an active receiving destination and matching `locationScanCode`. |
| POST | /api/v1/quality-inspections/{inspectionId}/dispose-rejected | Admin, warehouse manager with edit access to the inspection warehouse | Scrap all or part of the undisposed rejected quantity. Requires `quantity`, a 3–240 character `reason`, the matching quarantine `sourceLocationScanCode`, and an idempotency key. Serial products also require exactly one still-rejected `serialNumbers` value per unit. Posts an inventory count adjustment, disposition record and audit event atomically. |

ASN status changes are audited and use the same tenant-scoped idempotency records, `Idempotency-Key` and CSRF requirements as other procurement mutations. Announced and arrived notices protect their PO warehouse, line product identity and committed ordered quantities from PO edits; a PO line referenced by any notice cannot be removed, even after cancellation, so the saved history retains its foreign-key reference. Existing notices without package data remain valid and return an empty `packages` array. Arriving or cancelling a notice retains its package tree without changing the PO or stock. Physical goods are still recorded through `POST /api/v1/purchase-orders/{purchaseOrderId}/lines/{lineId}/receive`, with normal barcode and location-scan validation.

### Customer directory (local slice)

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | /api/v1/customers | Signed-in order reader | List customers relevant to the caller's order access. Order writers with edit access can search the tenant-wide directory by name. Read-only users see names only when the customer has an order in a viewable warehouse. For non-admins, email, phone and address fields are returned only when the customer has an order in a warehouse the caller can edit; hidden contact/address values are `null`. |
| POST | /api/v1/customers | Admin, warehouse manager with edit access to every warehouse | Create a customer with name and optional email, phone and primary address. Requires an idempotency key. Normalized duplicate names return 409. |
| PATCH | /api/v1/customers/{customerId} | Admin, warehouse manager with edit access to every warehouse | Update contact/address fields or active state with an optimistic `version`; stale versions return 409. |

Create supplier request:

    { "name": "Fern Supply Co", "email": "orders@example.test", "phone": "+49 30 555010" }

Create purchase order request:

    {
      "supplierId": "supplier-id-from-list",
      "warehouseId": "warehouse-id-from-list",
      "expectedDate": "2026-12-18",
      "lines": [{ "sku": "MOSS-001", "quantity": "12" }]
    }

Partial receipt request:

    {
      "locationId": "loc-receiving",
      "locationScanCode": "RCV-01",
      "quantity": "5",
      "lotCode": "SUPPLIER-BATCH-42",
      "barcode": "04012345678901",
      "expiryDate": "2027-06-30",
      "serialNumbers": ["SN-10001", "SN-10002", "SN-10003", "SN-10004", "SN-10005"]
    }

`locationScanCode` must match the selected receiving leaf's `code`. `warehouseId` is optional and defaults to the tenant's first warehouse. Purchase order reads expose `warehouseId`, `warehouseCode` and `version`, but not supplier cost snapshots. The receipt destination must be an active receiving leaf in the purchase order's warehouse; another warehouse's receiving location returns `409 PURCHASE_ORDER_WAREHOUSE_MISMATCH`. A receipt posts the stock movement, lot/expiry, receipt record, pending quality inspection, received quantity and purchase-order status atomically. A fully received purchase order means its physical quantities arrived; it does not mean inspection passed. Until accepted by inspection, new quantities cannot be transferred or reserved. Open and partially received POs can be edited with `expectedVersion`; line quantities cannot go below received quantities, received lines cannot be removed or switched to another product, and supplier/warehouse fields lock after the first receipt. Open and partially received POs may also be cancelled; the audit event records received and cancelled outstanding line quantities, and the PO cannot receive further goods. Repeated requests with the same key and payload return the original result with `Idempotency-Replayed: true`; reusing a key for a different request returns 409. This is a local SQLite increment with informational ASNs and optional package trees; basic supplier offers/pricing snapshots are implemented. Supplier price lists, currency conversion, supplier communication and inspection templates/sampling remain open.
Discrepancy reports are separate supplier-exception records. At report time, order number, line number, SKU, warehouse ID/code and expected outstanding quantity are snapshotted with the reported quantity. Shortage reports require a lower observed quantity; overage reports require a higher one. Wrong-item, damage, documentation and other reports retain the affected quantity for context. Reporting does not change stock, receipt lines or the PO. An admin or warehouse manager with edit access can resolve an open report using its current version, a typed `resolutionAction` (`supplier_credit`, `replacement`, `refund`, `no_action` or `other`), and a resolution note. Historical reports resolved before this field existed remain unclassified. Reporting and resolution are idempotent and transactionally audited; recording an outcome does not execute a supplier credit/refund/replacement, post inventory, alter receipts or create accounting entries.
For serial products, `serialNumbers` must contain one unique value per whole unit (maximum 1000 per receipt). Serial values are tenant/product-unique and are attached to the movement. `GET /api/v1/quality-inspections` returns each received serial and its current inspection status.

### Receive stock

POST /api/v1/receipts

    {
      "sku": "MOSS-001",
      "barcode": "04012345678901",
      "locationId": "loc-receiving",
      "locationScanCode": "RCV-01",
      "quantity": "4",
      "lotCode": "SUPPLIER-BATCH-42",
      "expiryDate": "2027-06-30",
      "serialNumbers": ["SN-10001", "SN-10002", "SN-10003", "SN-10004"],
      "reason": "Supplier receipt"
    }

`locationScanCode` must match the selected receiving leaf's `code`. `lotCode` is required. `expiryDate` is optional and uses `YYYY-MM-DD`. A batch code is unique per product; posting the same batch again is allowed only with the same expiry date. The code is normalized to uppercase. `reason` is optional and defaults to Supplier receipt. Destination must be an active receiving location. The response includes `qualityInspectionId` and `qualityStatus: "pending"`.

If the product has a catalog barcode, `barcode` is required and checked before posting. Products without a configured barcode can be received without a scan.

For a serial-tracked product, `serialNumbers` is required and must contain exactly one unique value per whole `quantity` unit. Other tracking modes reject this field. Serial identities cannot currently be reused by a new direct or purchase-order receipt; customer-return reuse is not implemented.

### Inspect or release a receipt

All three inspection quantities must sum exactly to the pending receipt quantity. Use `0` for an unused disposition. A reason of 3–240 characters is required. The inspection decision, quarantine transfer, idempotency record, audit event and outbox event commit together.

POST /api/v1/quality-inspections/{inspectionId}/inspect

    {
      "acceptedQuantity": "8",
      "heldQuantity": "1",
      "rejectedQuantity": "1",
      "acceptedSerialNumbers": ["SN-10001", "SN-10002", "SN-10003", "SN-10004", "SN-10005", "SN-10006", "SN-10007", "SN-10008"],
      "heldSerialNumbers": ["SN-10009"],
      "rejectedSerialNumbers": ["SN-10010"],
      "reason": "Two units need follow-up",
      "sourceLocationScanCode": "RCV-01",
      "quarantineLocationId": "loc-quarantine",
      "locationScanCode": "QA-01"
    }

Held and rejected quantities move to an active quarantine leaf in the receipt's warehouse; a location in another warehouse returns `409 QUALITY_QUARANTINE_WAREHOUSE_MISMATCH`. Accepted quantities stay in receiving and create an open putaway task. Later, a hold can be split between accepted and rejected; the accepted portion moves from quarantine to an active receiving leaf in the same warehouse and creates its own putaway task. Rejected quantities remain quarantined until an admin or warehouse manager records a full or partial scrap disposition. The disposition requires a matching quarantine source scan and a reason, posts an idempotent count-adjustment movement out of inventory, updates the per-inspection disposed amount and records audit/outbox state in the same transaction. Serial products require exact serial identities that remain rejected and have not already been disposed. Quarantine quantities with an unresolved hold or undisposed rejection cannot be cycle-count adjusted.

POST /api/v1/quality-inspections/{inspectionId}/release

    {
      "acceptedQuantity": "0.5",
      "rejectedQuantity": "0.5",
      "reason": "Follow-up inspection complete",
      "sourceLocationScanCode": "QA-01",
      "receivingLocationId": "loc-receiving",
      "locationScanCode": "RCV-01"
    }

POST /api/v1/quality-inspections/{inspectionId}/dispose-rejected

    {
      "quantity": "1",
      "serialNumbers": ["SN-10010"],
      "reason": "Damaged during return transit",
      "sourceLocationScanCode": "QA-01"
    }

`serialNumbers` is omitted for quantity- and lot-tracked products. For serial products, the list must exactly match the requested whole-unit quantity and each serial must still be rejected on this inspection and recorded at its quarantine location. `quantity` cannot exceed `rejected - disposed`; partial disposal is allowed. The command removes stock from quarantine using a count-adjustment movement with no destination. Replaying the same idempotency key and payload returns the original inspection result.

### Transfer / putaway

`GET /api/v1/putaway-tasks` returns up to 100 recent tasks, with open tasks first. Each task contains its receipt inspection, SKU/product, lot and expiry, source, suggested destination, `suggestionType`, human-readable reason, total/completed/remaining quantities, expiry flag and status. `suggestionType` is `expired_quarantine`, `same_sku`, `least_mixed`, `capacity_unavailable`, `no_destination` or `legacy`. Suggestions are deterministic: expired stock points to a quarantine location in the same warehouse with enough capacity; otherwise Squirrel prefers an active location already holding the SKU, then the location with the fewest distinct SKUs, then storage over pick-face and code order, skipping capacity-controlled locations that cannot fit the full open task. Existing accepted stock backfilled during upgrade has no historical suggestion and requires the operator to choose a destination. Partial completion is still available when a task does not fit in full. The capacity model checks unit volume only; it does not account for weight, dimensions, handling compatibility, congestion, safety margins or work batching.

`POST /api/v1/putaway-tasks/{taskId}/complete` requires `sourceLocationScanCode`, `destinationLocationId`, the exact destination `locationScanCode` and a positive `quantity`; optional `reason` is limited to 240 characters.

`GET /api/v1/putaway-tasks` returns the serial numbers still assigned to each open task. A serial task's completion must provide exactly the serials being moved; the API rejects numbers that are not assigned to that task or are no longer recorded at its source.

    {
      "sourceLocationScanCode": "RCV-01",
      "destinationLocationId": "loc-a01",
      "locationScanCode": "A-01-01",
      "quantity": "2",
      "reason": "Putaway"
    }

The quantity can be less than the task remainder; the task remains open until its full quantity has moved. Completion checks current eligible stock and reservations, posts the exact lot movement, updates task progress and audit/outbox state atomically, and supports idempotent retry. Non-expired accepted stock may go to storage or pick-face; expired stock may go only to quarantine. The destination must be in the source receipt's warehouse or the API returns `409 PUTAWAY_WAREHOUSE_MISMATCH`. Operators may complete tasks with stock-write permission. A receiving-to-storage movement through the general transfer endpoint also advances matching open tasks for compatibility.

POST /api/v1/transfers

    {
      "sku": "MOSS-001",
      "sourceLocationId": "loc-receiving",
      "sourceLocationScanCode": "RCV-01",
      "destinationLocationId": "loc-a01",
      "locationScanCode": "A-01-01",
      "quantity": "4",
      "reason": "Putaway"
    }

The source must have unreserved, quality-accepted stock; source and destination must differ. `sourceLocationScanCode` and `locationScanCode` must match the source and destination leaf codes. Same-warehouse transfers retain the existing location rules. For a transfer between warehouses, the caller needs edit access to both warehouses, the source must be in storage or pick-face (put away receipt stock first), and the destination must be storage or pick-face. Cross-warehouse movement is posted immediately as one atomic transfer operation, with one append-only movement row per allocated lot; there is no separate in-transit, dispatch or receiving record yet. The API allocates eligible lot-tracked stock using each product's configured FEFO/FIFO/LIFO policy and preserves lot identity. Destination capacity, available stock, expiry and quality rules still apply. The response and audit include both warehouse codes. A same-location request returns `400 TRANSFER_SAME_LOCATION`.

For serial-tracked products, `serialNumbers` is required with one registered, quality-accepted serial for each whole unit in `quantity`. The selected serials must currently be at the source, unreserved, and eligible for the destination; expired units can move only to quarantine. Receiving stock must still have its matching open putaway assignment. The response echoes the transferred serials, and immutable movement links retain their history. Serial stock can enter a shipping location only through the order pick workflow; direct transfers to shipping return `409 SERIAL_SHIPPING_TRANSFER_BLOCKED`. Other tracking modes reject `serialNumbers`.

### Cycle count

POST /api/v1/counts

    {
      "sku": "MOSS-001",
      "locationId": "loc-a01",
      "locationScanCode": "A-01-01",
      "lotId": "lot-id-from-inventory",
      "countedQuantity": "31",
      "reason": "Physical count",
      "expectedBalanceVersion": 4
    }

`locationScanCode` must match the selected location code. The count applies only to the selected lot at that location. A stale `expectedBalanceVersion` returns `409 CYCLE_COUNT_STALE`. A no-change count with no serial identity changes is saved without a movement. Quantity or serial identity changes are stored as pending and do not change stock until an admin or warehouse manager approves them. `GET /api/v1/cycle-count-adjustments` lists the scoped queue and history. `POST /api/v1/cycle-count-adjustments/{countId}/decision` accepts `{ "decision": "approved" }` or `{ "decision": "rejected", "reason": "Recount did not match" }`; rejection requires a reason. The reviewer must have warehouse edit access, and only admins/warehouse managers have the approval permission. Approval rechecks the expected lot balance version and quantity, reservation floor, quarantine hold and location capacity before posting count-adjustment movements. A stale approval returns `409 CYCLE_COUNT_STALE` and leaves the request pending. Submission, decision, rejection and every posted movement are audited; approved movements also trigger `inventory.count.post` workflows.
For serial-tracked products, `serialNumbers` is required and must contain one scanned serial for each whole unit in `countedQuantity`. Registered identities must be at the selected product, lot and location, except a previously counted-out identity may be counted as found again. Unregistered identities are retained as proposed gains and are registered only in the approval transaction. The count records observed, missing and gained identities. Approval checks that `gained - missing` equals the quantity variance; simultaneous gains and losses post separate movements so every serial transition remains traceable, including identity changes with zero net quantity. A gain creates accepted serial quality evidence under the same manager approval because the unit is already physically present at the counted stock location. `GET /api/v1/cycle-count-adjustments` returns `countedSerialNumbers`, `missingSerialNumbers`, `gainedSerialNumbers` and all `movementIds` for review. Other tracking modes reject `serialNumbers`.

For example, counting two units of a serial-tracked product adds `"countedQuantity": "2"` and `"serialNumbers": ["SN-10001", "SN-10002"]` to the request above.

### Create and reserve an order

POST /api/v1/orders

    {
      "customerId": "customer-id-from-directory",
      "warehouseId": "warehouse-id-from-list",
      "lines": [
        { "sku": "MOSS-001", "quantity": "2" },
        { "sku": "SOIL-010", "quantity": "1" }
      ],
      "allowBackorder": true
    }

`customerId` must refer to an active record from `GET /api/v1/customers`. For older clients, `customerName` remains accepted and creates a minimal customer record only for a caller with edit access to every warehouse; when the name already exists, normal order-warehouse access is sufficient. New order rows retain both the customer ID and a name snapshot, so later directory edits do not rewrite order history. A caller may also send both `customerId` and `customerName` to assert that the selected customer still has the previewed name; a mismatch returns `409 CUSTOMER_CHANGED`. Squirrel Brain uses this check to reject stale order previews. `warehouseId` is optional; when omitted, the tenant's first warehouse is used. The request accepts 1–20 order lines. Each order is bound to one warehouse, and the API reserves each requested line only from its storage/pick-face locations, applying each product's configured policy: FEFO orders by expiry (unknown last), FIFO by initial lot receipt time, and LIFO by newest initial lot receipt time. Serial-tracked order quantities must be whole units; eligible accepted serial identities are reserved along with their lot/location allocation. Expired stock is not reserved. If `allowBackorder` is omitted or false, insufficient stock rolls back the full order. If true, currently eligible stock is reserved and each shortage remains visible as a backorder; pending-QC, quarantined and expired units do not count as available. Backorders are derived from requested, shipped and active reserved quantities. Reservations expose their selected batch codes in the create response.

Each order snapshots the tenant currency and any configured product unit price and tax rate onto its lines. `GET /api/v1/orders` returns line/order net, tax and gross values in integer minor units only when every line has both settings; otherwise these totals are null and `financialsConfigured` is false. Quantity multiplication and per-line tax use exact integer arithmetic with half-up rounding. Product changes do not rewrite existing order snapshots. These are operational estimates, not invoice, statutory tax or accounting records; no discounts, tax jurisdictions or tax profiles are implemented.

`POST /api/v1/orders/{orderId}/backorders/reserve` accepts `{}` with an `Idempotency-Key` and the session's `X-CSRF-Token`. The caller needs `orders.write` and edit access to the order's warehouse. It retries allocation for each outstanding quantity using the product's configured rotation policy and stock currently eligible in that same warehouse, records the new reservations and any remaining backorder quantities, and writes an audit/outbox event in one transaction. If no backorder remains, it returns `409 NO_BACKORDER_QUANTITY`. Backordered stock cannot be picked until this reservation step allocates it.

### Cancel an unfulfilled order

POST /api/v1/orders/{orderId}/cancel

Send `{}` with an `Idempotency-Key` and the session's `X-CSRF-Token`. The caller needs `orders.write` and edit access to the order's warehouse. Cancellation is allowed only before any quantity is picked or shipped. The server releases every active reservation and its serial assignments, updates the order to `cancelled`, and writes the audit/outbox event in one transaction. Repeating the same key returns the original result. An order with picked goods must be shipped or have the goods returned to storage first.

### Receive a customer return

POST /api/v1/orders/{orderId}/returns

Send `{ "lineId": "...", "lotId": "...", "locationId": "...", "locationScanCode": "...", "quantity": "1", "reason": "...", "barcode": "..." }` with an `Idempotency-Key` and the session's `X-CSRF-Token`. `barcode` is required only when the product has a configured barcode. For serial-tracked products, also send `serialNumbers` with exactly one scanned identity per whole unit, for example `["SN-001"]`; each identity must have been shipped on this order line and lot, remain at the customer, and not already have been returned. The caller needs `orders.write` and edit access to the order and receiving location. The receiving location must be an active leaf of kind `receiving` in the same warehouse as the order, and its exact location code must be scanned. Returns are limited to the shipped quantity of the selected order line and original lot, less prior return receipts; attempts to exceed that amount return `409 RETURN_QUANTITY_EXCEEDED`. The receipt posts an append-only stock movement and creates a pending quality inspection atomically, retaining serial identity through QC. The returned units stay unavailable until QC accepts them, then use the normal putaway flow. The order list exposes each original shipped lot, its remaining returnable quantity and currently returnable serial identities. Repeating the same key and payload returns the original result.

### Confirm picking

POST /api/v1/orders/{orderId}/pick

Provide line IDs from GET /api/v1/orders. The response includes each line's outstanding `pickSources` and the order's `pickDestinationId`/`pickDestinationCode`. An empty object picks every remaining reserved quantity only when the order has no outstanding serial-tracked line; serial-tracked lines need explicit quantities and scanned identities. To pick selected quantities, send:

    {
      "lines": [{ "lineId": "line-id-from-orders", "quantity": "1.5" }],
      "locationScans": [
        { "locationId": "source-location-id", "locationScanCode": "A-01-01" },
        { "locationId": "shipping-location-id", "locationScanCode": "SHP-01" }
      ]
    }

Every source location actually used for the requested quantities and the active shipping leaf must have a matching entry in `locationScans`; unused locations may be omitted. For a serial-tracked line, include one scanned `serialNumbers` value per whole unit (maximum 1000 per line), for example `{ "lineId": "serial-line-id", "quantity": "2", "serialNumbers": ["SN-10001", "SN-10002"] }`. `GET /api/v1/orders` reports the line's `trackingMode` and lists still-pickable reserved serials under each `pickSource`. The selected serials must belong to that line's active reservation at the scanned source location; other tracking modes reject `serialNumbers`. The command moves reserved stock from storage/pick-face locations to the shipping leaf in one transaction. It keeps the reservation and lot attached to the staged stock, records the exact serial identities in both the movement ledger and pick confirmation, and records the actor and verified scan codes. Expired lots cannot be picked. Repeated requests cannot pick more than the remaining reservation.

Each order with pickable reserved stock has one versioned pick task. Admins and warehouse managers can assign or unassign it through `PATCH /api/v1/orders/{orderId}/pick-task` using `{ "assignedUserId": "user-id", "expectedVersion": 1 }`; send `assignedUserId: null` to unassign. The user must be active, have a pick-capable role and edit access to that order's warehouse. `GET /api/v1/warehouses/{warehouseId}/pick-assignees` returns eligible account IDs, display names and roles. Stale versions return `409 PICK_TASK_VERSION_CONFLICT`. A first picker can claim an unassigned task by starting the pick; once assigned, only that user can confirm it (`403 PICK_TASK_ASSIGNED_TO_OTHER`). Assignment, claiming and pick progress/completion are audited. The PWA can queue scan-confirmed picks locally only for tasks already assigned to the current user; the scoped cache includes the reserved serial choices and queues exact serial scans with the request. On reconnect, the regular endpoint rechecks warehouse access, order state, reservation quantities, scanned identities and location codes before mutation. Browser storage encryption and device-level controls remain open. Waves, batch/zone picking, device dispatch and camera/industrial scanner hardware remain open.

### Pack picked stock

POST /api/v1/orders/{orderId}/packages

Pack only quantities already moved to the order's scanned dispatch staging location. Send an `Idempotency-Key` and the session's `X-CSRF-Token`:

    {
      "packageCode": "ORDER-100-P1",
      "lines": [
        { "lineId": "line-id-from-orders", "quantity": "2" },
        { "lineId": "serial-line-id", "quantity": "1", "serialNumbers": ["SN-10001"] }
      ]
    }

The code must be unique within the order. Every line must have enough unshipped picked quantity; a serial-tracked line requires whole units and exactly one still-staged picked serial identity per unit. Package contents are immutable after creation. `GET /api/v1/orders` returns each package's code, status, contents and serial identities, plus each line's currently `packable` quantity and packable serial choices.

POST /api/v1/orders/{orderId}/packages/{packageId}/void

Send `{ "reason": "Repacked into a different carton" }` with an idempotency key and CSRF token. A packed package can be voided with a reason of 3–240 characters; its contents remain in audit history and its picked quantities/serials become available for repacking.

### Ship picked stock

POST /api/v1/orders/{orderId}/ship

Send `{ "packageIds": ["package-id-from-orders"] }` with an `Idempotency-Key` and the session's `X-CSRF-Token`. The non-empty list must contain unique packed packages belonging to this order; an empty object or an un-packaged quantity is rejected. Selected packages ship atomically, consuming their exact staged pick allocations and preserving lot and serial identities in movement history. The order stays open until every requested unit ships; `GET /api/v1/orders` reports partially shipped state and remaining packable quantities. Carrier labels and tracking references are not implemented.

## Squirrel Brain (local demo)

Compact local stock, trace, sales and valuation commands work without a configured model. For example, submit `{"message":"Stock SKU MOSS-001","locale":"en","localOnly":true}`. A local-only request with missing context fails without contacting a model. Free-form model calls require a configured provider. Set `SQUIRREL_AI_PROVIDER=ollama` for native Ollama `/api/chat`, `anthropic` for the Claude Messages API, or `openai-compatible` for compatible `/v1` endpoints; the latter remains the default when provider kind is omitted. Local loopback endpoints may use HTTP; non-loopback endpoints require HTTPS, an API key and `SQUIRREL_AI_REMOTE_ENABLED=true`. See [Brain setup](brain.md). An administrator may configure a validated local endpoint. External credentials remain operator-managed.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | /api/v1/brain/status | Signed-in users with stock read access | Report `not_configured`, `misconfigured` or `ready` without exposing credentials. |
| GET | /api/v1/brain/quotas | Stock read | Returns the current external destination, caller ID and daily usage. Admins see active accounts in their workspace. Other users see only themselves. Local models return an empty list. |
| PUT | /api/v1/brain/quotas | Admin with CSRF | Send `userId`, current `destination` and integer `dailyLimit` from 0 to 10,000,000. Zero revokes access. Changes are audited. A changed destination returns 409. [Counting and defaults](brain.md#external-model-access-and-daily-input-limits). |
| POST | /api/v1/brain/check | Admin | Accept `{ "confirmRemote": true }` only when needed and probe the configured provider with synthetic content. Returns connection and tool-calling capability only; even `not_configured` results include both flags as `false` and `durationMs: 0`. Limited to 3 checks per user per minute. A remote provider requires confirmation before any request is sent. The result and metadata are audited without response text or credentials. |
| POST | /api/v1/brain/assist | Stock read access plus action-specific proposal permissions | Accept `{ "message": "...", "locale": "de" }` and return a short answer using at most two permission-checked read tools. An explicit admin request to create/change a dashboard layout may instead return `layoutProposal`; an explicit admin request to create a workflow may return `workflowProposal`. Requests are limited to 12 per user per minute. |

Recognized help questions and explicit `Help:` or `Hilfe:` queries use `help.search` directly on the server. They return the best matching role-specific guide or a no-match message with providerId `squirrel-local`. The chat request counts toward the normal rate limit.

Read tools include `help.search`, `inventory.trace`, `inventory.replenishment`, `reports.movements`, `inventory.summary`, `inventory.search` and `products.search`. The aggregate summary includes warehouse-scoped customer-name counts from order history, open purchase orders, pending QC checks and accessible warehouse count alongside stock and order metrics. Read tools do not mutate stock or configuration. Per-product availability uses the same expiry and pending-inspection rules as the inventory view. For an admin request to create or change a dashboard layout, the server offers `dashboard.propose_layout` instead of read tools for that request. It uses enabled visual modules and their validated default configs, validates schema v2 and returns `{ "expectedVersion": 0, "layout": { ... } }` in `layoutProposal`. It does not create or alter dashboard revisions; review and explicitly save the layout with `PUT /api/v1/dashboard/layout` and its `expectedVersion` to create a draft, then publish separately with `POST /api/v1/dashboard/layout/publish`.

For an explicit admin request to create a workflow, the server instead offers `workflow.propose_definition` and returns `{ "definition": { ... } }` in `workflowProposal`. The server generates the definition ID and validates the data-only definition. The AI proposal is limited to allowlisted operational event triggers and one to three condition or in-app-notification steps. It cannot propose approval steps, schedules, external email, inventory actions or executable code. The proposal does not create a workflow row or job. Review and explicitly save it with `POST /api/v1/workflows` using `{ "definition": ..., "active": false }`; enabling it later is a separate admin action. Non-admins cannot receive either proposal type. The normal assist audit/outbox event records provider/model, tool IDs, outcome, duration, failure code and a canonical proposal hash (plus `expectedVersion` for dashboard layouts); prompt and answer text are not persisted. The optional remote adapter sends the prompt and selected tool schemas/results to the configured endpoint.

`POST /api/v1/brain/check` uses only the provider configured in the API process. Its JSON body allows only the optional `confirmRemote` boolean; it never accepts a provider, model, endpoint or key. When configured remotely, the route returns `428 AI_REMOTE_CONFIRMATION_REQUIRED` unless `confirmRemote: true`. It then sends a fixed synthetic health-check message and one no-side-effect tool definition. A ready result reports connectivity and whether the expected tool call returned `{ "ok": true }`; response text is discarded. A successful connection without the expected tool call is audited as `tool_calling_unavailable`. Provider failures return only the stable `AI_PROVIDER_UNAVAILABLE` or `AI_PROVIDER_REJECTED` code. The route is admin-only and limited to three attempts per user per minute. Not-configured results return `connected: false`, `toolCalling: false` and `durationMs: 0`; other failed results also include both false capability flags and a duration. Audit metadata includes provider/model identifiers, remote flag, outcome, capability result, duration and stable error code when applicable; prompts, model output and credentials are omitted.

## Workflows (local demo)

Workflow definitions use the restricted data-only contract in [WORKFLOW_SPEC.md](../WORKFLOW_SPEC.md). A trigger is one exact outbox event type, a fixed interval from 1 to 10,080 minutes, or a five-field cron expression with optional IANA `timeZone` (default `UTC`), for example `{ "type": "cron", "expression": "0 9 * * MON-FRI", "timeZone": "Europe/Berlin" }`. Cron supports numeric values, lists, ascending ranges, steps, month/day names and common calendar macros. Scheduled ticks are durable, tied to the active immutable definition version, and create an audit/outbox event and workflow run transactionally. A retry reuses the same tick identity; missed intervals or cron times are skipped instead of replayed in a burst. Updating or deactivating a definition cancels its pending ticks, while already-claimed ticks recheck the active version and become no-ops when stale. Steps support typed conditions, human approvals, in-app notifications and email drafts. A draft can offer an optional local Brain review and request delivery. Only a separate admin decision can submit the reviewed text to a configured relay. New definitions are inactive unless `active: true` is supplied. Definition updates require the expected version and create an immutable version record.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | /api/v1/workflows | Admin, warehouse manager | List current definitions and versions. |
| POST | /api/v1/workflows | Admin | Create a definition (`{ "definition": { ... }, "active": false }`). |
| PUT | /api/v1/workflows/{workflowId} | Admin | Save a new version with `{ "expectedVersion": 1, "definition": { ... }, "active": true }`. Stale versions return 409. |
| POST | /api/v1/workflows/{workflowId}/archive | Admin | Send `{ "expectedVersion": 1, "confirmArchive": true }` to remove the workflow from the library and cancel pending schedule ticks. A stale version returns 409. An unknown or already archived ID returns 404. The ID stays reserved and existing runs retain their approval state. |
| POST | /api/v1/workflows/dry-run | Admin | Validate and plan a supplied definition/event without database writes; event tenant must match the signed-in tenant. |
| POST | /api/v1/workflows/dry-run/sample | Admin | Accept `{ "definition": { ... }, "details": { ... } }`; the server builds a sample event envelope from the signed-in tenant and actor and returns the plan without database writes. Sample aggregate types are `product` for catalog product creation, update and import, `inventory_movement` for posted counts, `workflow_schedule` for schedules and `workflow_sample` for custom events. Details come from the request. Use the full dry run for custom aggregate IDs and types. |
| GET | /api/v1/workflow-runs | Admin, warehouse manager | List the latest 100 runs. |
| GET | /api/v1/workflow-approvals | Admin, warehouse manager | List pending approvals with the action digest required for a decision. |
| POST | /api/v1/workflow-approvals/{approvalId} | Admin, warehouse manager | Decide with `{ "decision": "approve", "actionDigest": "..." }` or `reject`; a stale digest returns 409. |
| POST | /api/v1/workflow-email-drafts/:draftId/rewrite | Admin | CSRF required. Submit `decision` (suggest, apply or discard) and the displayed `actionDigest`. Reload drafts after each decision. Stale requests return HTTP 409. See [optional Brain review](../WORKFLOW_SPEC.md#optional-brain-review). |
| POST | /api/v1/workflow-email-drafts/:draftId/decision | Admin | CSRF required. Submit `decision` (send or reject) with the displayed `actionDigest`. Check `delivery` in the response. HTTP 409 prevents stale or duplicate requests. See [relay setup](../WORKFLOW_SPEC.md#confirming-delivery). |
| GET | /api/v1/workflow-email-drafts | Admin | Latest 100 completed local drafts for this tenant with run, step, workflow version, time, recipient, subject and message. See [draft templates](../WORKFLOW_SPEC.md#local-email-drafts). |
| GET | /api/v1/workflow-notifications | Admin, warehouse manager | Read persisted in-app notifications. |

The API and worker must point at the same local database. Start the API as usual, then run `pnpm worker` in a second terminal. The worker polls every second by default (configurable with `SQUIRREL_WORKER_POLL_MS`) and claims batches of up to 25 outbox events and scheduled jobs. Both processes use `.squirrel/demo.sqlite` by default; set `SQUIRREL_DB_PATH` consistently if using another path. This worker and SQLite setup are a local demo, not a production deployment recipe.

## Dead-letter recovery (local demo)

Only admins can inspect or replay failed delivery events. The admin **Job queue** page provides this control in the UI. `GET /api/v1/outbox/dead-letters` returns the latest 100 dead letters with the last error. `POST /api/v1/outbox/dead-letters/{eventId}/replay` requires a reason between 3 and 240 non-whitespace characters, for example:

    { "reason": "Corrected the workflow configuration" }

The server only replays an event that is still dead-lettered. It resets attempts to zero and makes the original immutable event available to the worker immediately. The replay action, reason, previous attempt count and previous error are written to audit history in the same transaction. A second replay request returns 409. The replay audit event uses the reserved `system.*` namespace and cannot trigger a user workflow.

Only admins can use these scheduled-job endpoints. `GET /api/v1/background-jobs/dead-letters` returns up to 100 tenant-scoped jobs with type, target, schedule time, last failure time, attempts and error. `POST /api/v1/background-jobs/dead-letters/{jobId}/replay` accepts the same `{ "reason": "..." }` body. It only requeues a job that is still dead-lettered, resets attempts to zero and makes the existing job available immediately. The job identity and payload stay unchanged; replay details are written to audit history in the same transaction. A second replay request returns 409. Scheduled workflow ticks still recheck their immutable workflow version, and approval expiry remains idempotent when the approval is already resolved.

## Error behavior

Examples: 400 INVALID_QUANTITY, 400 IDEMPOTENCY_KEY_REQUIRED, 401 UNAUTHENTICATED, 401 AUTH_FAILED, 403 CSRF_INVALID, 403 FORBIDDEN, 404 PRODUCT_NOT_FOUND, 409 INSUFFICIENT_AVAILABLE_STOCK, 409 COUNT_BELOW_RESERVED, 409 NOTHING_TO_PICK, 409 PICK_REQUIRED, 409 PICK_QUANTITY_EXCEEDED, 409 PICKED_QUANTITY_EXCEEDED, 404 ORDER_LINE_NOT_FOUND, 409 ORDER_NOT_SHIPPABLE, 429 LOGIN_RATE_LIMITED. Validation errors are rejected before domain mutation.

The demo API has no OpenAPI document yet; the production contract is specified in ARCHITECTURE.md.
