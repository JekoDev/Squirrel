# Squirrel Security Baseline

**Status:** Design target, not a security certification or audit.  
**Applies to:** Core, web/mobile clients, modules, workflows, AI tools, connectors, build and deployment.

## Implemented local-demo controls and limits

The localhost demo has a one-time, transaction-guarded first-admin bootstrap that requires both a loopback Host and loopback socket peer. Native mode must not be exposed through a reverse proxy that rewrites Host to localhost, because the API can only verify the proxy's socket peer. Proxy deployments must use container mode with an operator-provided `SQUIRREL_BOOTSTRAP_TOKEN` of at least 32 characters, keep the container port private, send `Host: localhost` upstream, and allowlist the browser's public Origin. A valid token permits the container-network socket peer while bootstrap still requires a loopback Host. Without the token, the API and health endpoint start but bootstrap fails closed. Passwords use salted scrypt hashes (N=32768, r=8, p=1, 64-byte derived key), with generic login failures and server-side checks for four fixed roles. Admins can create accounts, change roles and activate/deactivate accounts; role or active-state changes revoke existing sessions, and admins cannot change their own role or deactivate themselves. Every role can change its own password after current-password verification; admins can reset another account, which revokes all of that user’s sessions. Password hashes and values are excluded from audit details. Users can create a single-use recovery code after password verification. Administrator resets are available. Email recovery is not configured. It stores a hash of each random session token, uses an HttpOnly/SameSite=Strict cookie with a 12-hour absolute expiry, supports server-side logout revocation, requires a CSRF header for state-changing session requests, and marks API responses no-store. Login throttling uses network and account scopes backed by database records. The API also supports authenticator enrollment and operator-configured MFA policies. See the [operator instructions](README.md) for key custody and recovery. Session cookies use Secure on direct HTTPS requests or when forced by configuration, including trusted proxy mode.

The API validates every Host header against a loopback-only default and validates any supplied browser Origin against the request scheme and Host authority or an exact operator allowlist. It does not trust forwarded host/protocol headers. The current browser offline slice stores only products, locations, warehouses and inventory in IndexedDB under the tenant/user pair, and allows offline viewing for up to eight hours. Offline restoration requires a tab-bound `sessionStorage` identity to match a minimal origin-wide tenant/user scope marker; neither contains a password, cookie or CSRF token. A missing/mismatched marker or a session transition blocks offline access, and storage/BroadcastChannel/focus signals invalidate stale tabs. Authenticated API reads also validate a supplied session CSRF token, so a stale tab cannot read the next account's data after a cookie change. The service worker caches the app shell and static assets, never `/api/` responses. Offline cycle counts, picks, receipts and putaways are durable IndexedDB records and retain their original idempotency key until the server confirms them or the user removes a conflict. Signing out with unsent actions requires explicit confirmation and removes the old tenant/user snapshot and all four queues before ending the session; if storage cleanup fails, logout is blocked. Changing tenant/user scope performs the same scoped cleanup before adopting the new offline identity, and failure blocks cached access and the account switch. Complete login/logout flows serialize across tabs when Web Locks are available; an expiring local-storage lease is the fallback, and the transition lease renews during long requests. WebCrypto seals the snapshot and queue payloads with AES-256-GCM using non-exportable keys stored in IndexedDB. Record authentication binds the store, tenant, account, generation and row ID. The API rechecks authorization on replay. Same-origin code on a compromised or unlocked device may still use the keys. Physical shared-device testing remains open.

API responses also carry a baseline Content Security Policy (self-only scripts, no objects or framing, and inline styles allowed for the current UI), strict referrer handling, MIME-sniffing protection, frame denial and a restrictive Permissions Policy. HSTS is emitted only when the API directly observes HTTPS; forwarded protocol headers are not trusted. This does not configure a trusted reverse proxy, static web server, CORS or a production nonce/hash-based CSP. Browser compatibility and deployed HTTPS behavior remain unverified.

The Docker Compose demo opts into `SQUIRREL_CONTAINER_MODE=true` so the API can listen on the container interface; Compose publishes that port only on host loopback. The opt-in is rejected for non-wildcard network addresses and must not be combined with LAN/public port publishing.

Workflow routes also use fixed server-side permissions: admins manage definitions and run dry-runs; warehouse managers can read workflow state and decide pending approvals. Definitions are parsed by a fixed, allowlisted DSL; workflow/system control events cannot recursively trigger definitions. Outbox dead-letter inspection and replay are admin-only; each replay requires a reason and writes a new audit event in the same transaction as the requeue. Local routes resolve tenant context from the authenticated session; optional tenant creation is gated by an operator-configured allowlist and creates the first admin atomically. The SQLite profile relies on application-level tenant checks. PostgreSQL adds database policies. OIDC/SSO, email recovery and invitations, a general resource-policy editor, production enrollment review and independent security assessment remain open.

Warehouse access requests are enforced by the API with SQLite and PostgreSQL repositories. An employee can request view/edit access; only an admin or a warehouse manager with edit access to the target warehouse can decide. Self-decisions are denied, denials require a reason, pending requests are unique per user/warehouse, and approval plus grant update, session revocation and audit/outbox write is transactional. The request-form directory reveals warehouse ID/code/name but no stock or location data. The PostgreSQL integration test also exercises a concurrent grant revocation. A general resource-policy framework remains open.

Partner and account listings also apply field and warehouse scope in the local API: non-admin supplier email/phone requires procurement permission plus edit access to a warehouse; order writers with edit access can search tenant-wide customer names, while read-only users see names only for customers with an order in a viewable warehouse; non-admin customer contact/address fields require an order in a warehouse the caller can edit. Warehouse managers see only accounts sharing one of their viewable warehouses, with only those warehouse grants included. Admins retain full tenant-level access. Regression tests cover read-only managers, viewers, operators and A/B warehouse isolation. This is SQLite application-layer evidence; it does not replace the required PostgreSQL/RLS and full release authorization review.

## 1. Security principles

- Deny by default; least privilege at the user, service-account, module, connector, model-tool and deployment levels.
- Enforce tenant, record, field, module, API and workflow permissions in the server Core. Hiding a screen or AI tool is not authorization.
- Treat user text, imported files, product metadata, connector/API responses, webhook bodies, plugin manifests, model output and local sync queues as untrusted.
- Keep business invariants deterministic and central. No model or connector writes the database directly.
- Minimize data movement and retention. Local-first is a deployment preference, not an automatic guarantee that every configured connector/model stays on-device.
- Record consequential access and decisions without placing credentials, raw PII, complete prompts, or unnecessary business payloads in logs.

## 2. Authentication and session controls

- Production passwords should use Argon2id with current, reviewed parameters and per-password salt; optionally reject known compromised/common passwords. Never encrypt passwords for later retrieval. The local demo uses Node scrypt as an implementation baseline and has not been performance-tested.
- Interactive browser sessions use random opaque IDs in Secure, HttpOnly, SameSite cookies, rotation after login/privilege change, idle and absolute expiry, server-side revocation, and CSRF tokens/origin checks on state-changing requests.
- Rate-limit login, password reset, MFA enrollment/recovery, invitations and high-cost endpoints by account/network/device policy. Avoid account enumeration in recovery responses.
- Require MFA support and step-up for security administration and configured high-impact operations. Recovery tokens are single-use, short-lived, and auditable.
- OIDC/SSO is optional. Validate issuer, audience, signature, nonce, redirect URI and state; map identities to explicit tenant memberships. SSO does not automatically grant admin roles.
- Service accounts use scoped, expiring, hashed API tokens or OIDC client credentials; no shared default secrets. Support revocation and last-used visibility.

## 3. Authorization and tenant isolation

Authorization policy evaluates actor type, tenant membership/status, action permission, target/resource scope, field classification, module state, workflow context and delegation limit. It runs in the application command/query layer for UI, REST API, worker jobs, sync replay, Bridge and Brain. Re-evaluate authorization at execution time.

For PostgreSQL:

- Separate app runtime and migration-owner roles. App role is non-superuser, non-owner where practical, and has no BYPASSRLS.
- Set tenant/actor context transaction-locally only after membership verification. All tenant tables have ENABLE ROW LEVEL SECURITY plus FORCE ROW LEVEL SECURITY where compatible. Use policies that deny when context is missing and constrain both visible rows (`USING`) and inserted/updated row values (`WITH CHECK`).
- Use explicit policies for reads and writes; composite (tenant_id,id) foreign keys, scoped unique indexes and query filters provide additional defenses.
- Never rely on client tenant headers, opaque IDs, UI routes or AI tool lists to isolate tenants.
- Background jobs carry a tenant ID, initiating identity/service, required permissions and correlation ID. Worker revalidates the tenant and authorization; no global “system user” that bypasses policy.

The SQLite demo profile enforces tenant scoping in application code and can serve multiple tenants. Optional in-app provisioning is disabled by default and requires an operator allowlist of source tenant IDs; tenant creation and first-admin setup are atomic. This profile has no PostgreSQL RLS, database-enforced tenant isolation, or production approval. It remains for localhost demo use only.

The PostgreSQL API uses a restricted runtime role and transaction-local tenant context. The disposable PostgreSQL suite exercises tenant isolation, authenticated warehouse restrictions, concurrent access changes and crash recovery. The tenant setting alone cannot establish membership or protect against arbitrary SQL under the runtime role. Keep application authorization and parameterized queries in place. These local runs do not establish production deployment readiness.

Field-level restrictions apply to API serialization, exports, search, events, dashboard bindings, AI context, audit views and connector mappings. Record-level access is checked on every target, including nested IDs. Return indistinguishable 404/denial behavior where exposing existence would leak another tenant's data.

## 4. Input/API/browser controls

- Validate all request and response boundaries with versioned JSON Schema. Reject unknown write keys and oversize arrays/strings/depth. Normalize identifiers and barcode input centrally.
- Use parameterized database queries. Never concatenate user text into SQL, filters, workflow expressions, shell commands or filenames. No generic SQL endpoint is exposed to Brain or modules.
- Apply request body/response limits, pagination caps, timeouts, rate limits, idempotency, and concurrency controls. API errors use safe stable codes; no stack, SQL, file path, token, or secret in production response.
- The local demo stores failed-login windows in SQLite with hashed account-plus-network and network keys. This survives an API restart but is still a single-process demo control, not a distributed limiter.
- Use output encoding and sanitizer for any rich text/Markdown; React escaped rendering is not sufficient for unsafe HTML or imported markup.
- Configure Content Security Policy with nonces/hashes and minimal origins; HSTS and secure headers for HTTPS deployments; CORS allowlist, not * with credentials.
- CSRF protection for cookie-authenticated writes. The local API validates Host against loopback-only defaults, and validates supplied Origin against the request scheme and Host authority or exact `SQUIRREL_ALLOWED_ORIGINS` entries. Bootstrap also checks the actual socket peer; container bootstrap requires `SQUIRREL_BOOTSTRAP_TOKEN`. Configure `SQUIRREL_ALLOWED_HOSTS` for custom hostnames; forwarded headers are never used by these checks.
- Protect against SSRF: connector/model URLs are administrator-configured, scheme and DNS/IP checked, private/link-local/metadata addresses blocked unless explicitly allowed for a local service, redirects revalidated, DNS rebinding mitigated, response size/time limited, and egress filtered where possible.

## 5. Secrets, files, and cryptography

- Never store secrets in source, manifests, layouts, workflow definitions, model prompts, logs, backups as plaintext, or exported config.
- Store connector/provider secrets encrypted with an authenticated encryption scheme; envelope key comes from OS secret store or deployment secret manager. Require operator-provided master key in production and document rotation/backup key custody. Avoid “encrypt with a key stored beside the ciphertext.”
- Use TLS for remote clients and connector traffic when supported. Local deployment may terminate TLS at an explicitly trusted reverse proxy; document local-network trust and cookie requirements.
- Uploaded files use allowlisted type/size, generated object names, content sniffing, malware scan/quarantine where available, private storage, tenant-scoped download authorization and short-lived links. Never render uploads as active HTML/SVG.
- Do not cache passwords or provider credentials on mobile. Offline cache is scoped, bounded, expires, and clears on confirmed logout or tenant/user switch; unsent actions require an explicit discard confirmation. Use WebCrypto protection where platform support permits. Document that browser-managed keys cannot protect a compromised/unlocked device.
- Backups are encrypted, access controlled, integrity checked, retention-limited and restore-tested. Backup access is audited separately from app access.

## 6. AI, workflow, and module controls

- Model provider configuration is off by default. The admin settings panel stores only local loopback endpoint/model metadata per tenant and no API key; resetting to a remote server-environment provider requires confirmation. Cloud endpoint and credential changes remain operator-managed.
- Tool executor independently verifies permissions and policy, validates normalized arguments, enforces deadlines/quota, and records receipt. The model cannot access SQL, shell, files, secrets, arbitrary URLs or internal admin APIs.
- High-impact confirmations are bound to actor, tenant, exact action digest, target/resource versions, approver, expiry and nonce. A confirmation does not replace authorization.
- Treat retrieved/database/document/model output as untrusted. Keep tool schemas and system policy isolated, minimize context, filter protected fields, and test indirect prompt injection. Do not retain chain-of-thought.
- Workflow definitions use a fixed schema and interpreter with allowlisted operators/actions. No eval, dynamic imports, unconstrained expression language or model-authored code.
- Plugin manifests and schemas are validated; capabilities are explicit, signed artifacts are verified, and untrusted executable extensions are isolated from the API process. No plugin gets raw DB handles or unrestricted host filesystem/network.

OWASP's current AI Agent guidance explicitly says that classifying a tool does not authorize the action; execution must independently check the actor and exact action, apply least privilege, bounded chaining, structured validation and confirmation for high-impact operations. See [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html).

## 7. Stock and financial integrity

- Stock ledger posts, reservation changes, balance projections, outbox records and audit events are atomic.
- The local SQLite demo offers an admin-only, preview-first repair for derived aggregate/lot balances. It validates movement/reservation identity and feasibility, requires exact confirmation, records audit/outbox in the same transaction, and verifies the rebuild before commit. It never rewrites movement history; PostgreSQL and production recovery remain unimplemented.
- Stock is never merged from stale offline absolute totals. The current offline cycle-count observation includes its expected lot version and is re-authorized by the server before it is recorded; approval checks the current version before posting. Future offline pick/receipt actions must be linked to server-issued tasks and recheck availability, lot/expiry/hold and version before commit.
- Posting and payment/export-side effects require idempotency. Reversals are compensating records, not mutation of posted history.
- Tax, currency, rounding, valuation and discount logic are deterministic, versioned and reproducible. LLM outputs cannot set tax results, totals, payment instructions or certified document status.
- Sensitive employee productivity views are separately permissioned and minimized; do not infer productivity from incomplete task traces.

## 8. Build, deployment, and operations

- Pin dependency lockfiles; review dependency provenance, licenses and transitive additions. Run dependency and secret scanning, static checks, unit/integration/API/security tests and container/image checks in CI.
- Build artifacts from reviewed source; sign release packages/images and publish checksums. Updates verify signatures and compatibility before applying migrations. Do not auto-run an unverified plugin or model package.
- Production startup rejects missing admin secrets, insecure session keys, wildcard CORS, public unauthenticated model endpoints, unsafe debug flags and writable plugin source mounts.
- Health endpoints expose liveness/readiness only. Admin diagnostics are authenticated, tenant-safe and redacted.
- Maintain a documented vulnerability reporting channel and supported-version policy before public release. Prepare incident response, credential rotation and affected-user notification procedures.
- Automated security tests include CSRF/XSS/injection, SSRF, broken access control, tenant escape, field leakage, upload abuse, replay/idempotency, prompt injection, and privilege delegation.

## Report a vulnerability privately

Use [GitHub Private Vulnerability Reporting](https://github.com/JekoDev/Squirrel/security/advisories/new) under Security → Report a vulnerability. If the form is unavailable, keep the details private. Do not post sensitive details in issues, pull requests or discussions.

Include the affected version or commit, the impact and minimal steps using synthetic data. Remove credentials, tokens, customer records and private server addresses from attachments.

We support the latest released version. Before the first release, reports against the current default branch are welcome. We review reports on a best-effort basis without a fixed response deadline. Maintainers assess impact, reproduce the problem privately, coordinate a fix with the reporter and publish guidance for affected users when a fix or mitigation is available.

## 9. Minimum release security gates

1. Cross-tenant negative tests pass for direct reads, nested relations, search, exports, workflow, job replay, module data, Brain tools and mobile sync.
2. Stock concurrency and duplicate retries cannot oversell/overdraw; audit remains append-only.
3. Authorization is checked server-side for every mutating API/tool/worker command.
4. No default credentials or unauthenticated admin route. First-admin bootstrap must be race-safe, one-time and closed after enrollment. The demo implements a transaction-guarded first-user check but has no production enrollment ceremony and does not satisfy all production release gates.
5. Secret scan, dependency scan, API schema validation and threat-model review complete; findings are triaged with owner and disposition.
6. External model/connector data flows, logs and backup keys are documented; no integration is described as tested unless it was exercised against that system.

This document defines design intent. It does not claim OWASP certification, legal compliance, penetration-test completion, or regulatory approval.
