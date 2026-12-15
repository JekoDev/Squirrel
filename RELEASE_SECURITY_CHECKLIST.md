# Public release security checklist

This checklist tracks the production release review. Publishing a development preview does not certify production readiness. Record the date, commit, tool versions, results, findings and remediation evidence when running the review. Recheck the exact commit and Git history that will be published.

### Source preview review · 2026-12-15

The [Windows job for 965b627](https://github.com/JekoDev/Squirrel/actions/runs/49444539721/job/152202158805) installed and upgraded a package with a disposable identity and signing key, verified the installed executable and removed the package. It also checked WebView2 session handling. The Windows x64 dependency check for `0d36e7a` compared 101 local crate archives against Cargo.lock and 4,200 extracted files against their archives. Other platforms and the final candidate still need separate coverage. The [desktop packaging notes](apps/desktop/README.md#build-and-verify-from-source) identify the sources of the WebView2 notices. A matching digest does not establish that the dependency is safe or its licensing is suitable for distribution.

The [buildless Java scan for 0d36e7a](https://github.com/JekoDev/Squirrel/actions/runs/49445423271/job/152205215193) reported all three Java sources scanned but failed to retrieve inferred Android dependencies. Two alerts disappeared without Android source changes. Keep both in the review until the scan with the actual Android SDK and the device checks are evaluated. The Java workflow now compiles the shared app and scanner code using the Android build script. Review extraction diagnostics and source coverage on the final candidate.

The [hosted tests for 6e9d113](https://github.com/JekoDev/Squirrel/actions/runs/49438490011) passed 460 tests with zero skips, including the Linux symlink case. The workflow checked the working tree, index and reachable history, built the production client, and verified PostgreSQL restore. The server wizard created an admin in a private installation and removed the bootstrap code. Its Caddy test used a local CA, verified HTTPS, checked that the API had no host port and received HTTP 401 for anonymous inventory access. Public DNS, certificate issuance and the intended deployment still require independent verification.

The [corresponding CodeQL run](https://github.com/JekoDev/Squirrel/actions/runs/49438489982) left 17 high and three medium alerts on main. These are counts at that commit. Keep the final review open until the release candidate is scanned and each remaining alert has evidence of resolution.

The [hosted CI run for 8a2963e](https://github.com/JekoDev/Squirrel/actions/runs/49430478165) passed all 456 tests without skips, the production build and both Compose checks. The [next run](https://github.com/JekoDev/Squirrel/actions/runs/49431390695) also exercised first-admin setup and bootstrap code removal using the actual server wizard on a disposable Linux host. GitHub private vulnerability reporting, secret scanning and push protection were enabled when checked. The default workflow token has read permissions and cannot approve pull requests.

The [CodeQL run for 48e81e4](https://github.com/JekoDev/Squirrel/actions/runs/49431390613) reported 24 findings across application code, tools and tests. Review and disposition remain open. No production release is approved by these checks.

The local application build passed TypeScript and Vite. The SQLite and PostgreSQL test run passed 442 of 446 tests with four skips. Both Chrome scenarios and the directory junction check passed separately. The Windows file symlink test remained unavailable. The scanner used simulated frames. Authentication checks covered session, permission and CSRF enforcement, including denial of unmapped routes. Offline replay tests covered stale generations. The sample environment binds to loopback with remote AI disabled and credentials blank.

On 2026-12-15 both production and full pnpm audits reported no known advisories. Registry names, versions and integrity metadata matched all 211 lock entries. This does not detect all malicious packages.

After both browser builds, [the notice check](scripts/check-browser-notices.mjs) compares the project license and the complete installed LICENSE texts for six web dependencies and three demo dependencies, ignoring line endings and outer whitespace. It checks the separate Nayuki attribution too. [Packaging](scripts/package-landing.py) carries these notices into the standalone demo and the full site. Text matching alone does not establish distribution rights.

The [ZXing maintainers](https://github.com/zxing-js/library/releases/tag/v0.22.0) corrected an erroneous MIT declaration in 0.22.0. Squirrel now pins 0.23.0. The installed declaration and web notice heading both say Apache-2.0. The check requires the Apache 2.0 text and the accompanying jai-imageio notice. The demo does not bundle the scanner.

On 2026-12-15 the npm archive for `@zxing/library@0.23.0` matched the SHA-512 lock entry and all 1,892 installed files matched its regular files byte for byte. The [decoder test](tests/scanner-labels.test.mjs) covers Code 128, QR, Data Matrix and empty frames. The [mobile browser test](scripts/check-scanner.mjs) passed with synthetic Code 128 camera frames and the production bundle. Physical camera acceptance remains separate.

The public preview is intended for local evaluation with sample data. Keep signing keys, databases, backups, logs, local model weights, installer outputs and unreviewed archive history out of the public branch. The production items below remain open until supported by release evidence.

Automated CodeQL, locked dependency-audit, pull-request dependency-review and Dependabot workflows are configured. Their presence does not satisfy this checklist: run them on the release commit, inspect the reports and complete the remaining manual review items.

The repository includes a local `pnpm security:preflight` check (`node scripts/security-preflight.mjs` runs it directly). It scans the working tree for a small set of high-confidence token/private-key formats, suspicious long secret assignments, and sensitive file types such as `.env`, private-key/certificate files and SQLite databases. It skips `.env.example` placeholders, dependency/build directories, the app's ignored `.squirrel` runtime data and generated `.sqlite-maintenance-test-*` fixtures, plus binary contents, and never prints matched secret values. On 2026-12-11 and again on 2026-12-13, the direct Node command found no obvious secrets or sensitive working-tree artifacts. In this managed Windows sandbox, the `pnpm security:preflight` wrapper was blocked before execution by `EPERM` while pnpm tried to create a workspace symlink. This is a fast preflight only: it does not inspect Git history, prove that a value is valid, detect every credential format, replace dependency/static/dynamic testing, or close this checklist by itself.

The separate `pnpm security:history` check (`node scripts/security-history-preflight.mjs` directly) walks all reachable branch, tag and reflog commits, including deleted paths. It checks sensitive artifact filenames even when the content is binary or oversized, scans each unique text blob once, reports only abbreviated commit/blob IDs, paths, line numbers and rule names, and reports binary/oversized skip counts. It exits nonzero when findings exist or when no reachable history can be scanned. Tests cover a removed synthetic secret and a historical SQLite artifact in a temporary repository. Very large histories may take time or exceed the scanner's bounded Git output buffer; these conditions fail explicitly, never as a clean scan. It is still a small heuristic preflight and does not replace a full history audit or credential rotation review.

### Pre-commit review

Run `pnpm security:index` or `node scripts/security-index-preflight.mjs` after staging. The scanner reads the entire index from Git objects, including forced additions under ignored directories. It catches staged content that has since been replaced in the working tree. It fails on an empty or conflicted index, detected snapshot changes, unreadable blobs, oversized entries above 2,000,000 bytes and non-regular entries such as symlinks or submodules. Review these entries separately before changing release policy. Binary contents are counted and skipped. UTF-16LE and UTF-16BE exports with a BOM are decoded by all three preflights. Untracked files are outside the index scan.

CI checks the checked-out index in addition to the working tree and history. Repeat all checks against the final release candidate. A temporary staging rehearsal cannot establish which files will ultimately be published.

### Local rehearsal on 2026-12-14

#### Handling markers and release media

On 2026-12-14 Node 24.13.1 and pnpm 11.25.0 were used before the first commit. A frozen offline lockfile-only install with scripts disabled matched all nine workspace manifests. SHA-256 of pnpm-lock.yaml remained `22a715a129dd944f43a4a50577a2be5e8bd2728b5ecbee7902151fe640a42f09`. The online pnpm audit reported zero advisories among 206 dependencies. This does not cover malware or licences.

Working-tree preflight and an isolated index rehearsal (397 entries, 364 unique text blobs, 32 binary entries, zero oversized entries) found no matches. The index snapshot predates the image tests, workflow update and later documentation. Android signing files and packages now trigger the shared sensitive-file check. The image tests examined PNG chunks, JPEG segments and trailing bytes, including the reviewed colour profile. ffprobe found one H.264 video stream and no audio in each demo MP4. Inspect visible content separately.

The full PostgreSQL run covered 413 tests with 409 passes and four skips. Chrome confirmed separate product and lot markers on picking, including the offline cache. The junction case also passed separately. The Windows file symlink test remains skipped. CodeQL is configured for Java in addition to JS/TS and Python. This rehearsal predated the hosted scans and public Git history. Repeat all gates on the actual candidate, including the index, reachable history, security review and hosted checks.

#### Earlier snapshot

A temporary Git repository staged 319 candidate paths from the working tree. The index preflight reported 299 unique text blobs, 19 binary blobs, zero oversized blobs and zero findings. One text blob was shared by multiple paths. A separate PNG structure check found only IHDR, sRGB, gAMA, pHYs, IDAT and IEND chunks and no trailing data in those 19 images. Inspect screenshot content separately before publication. No release commit or public remote existed for this rehearsal.

### Additional coverage verified on 2026-12-13

- [Local process recovery](docs/postgres-stock-contention.md#process-crashes) passed for PostgreSQL receipt retries and internal workflow notifications. Host failover and external delivery remain unverified.

The history preflight also inspects raw commit objects and annotated tag objects, including nested tag annotations. Metadata line numbers refer to the raw Git object. The scanner disables replacement objects, rejects shallow repositories and fails on unreadable blob metadata. Synthetic repositories cover replaced commits, nested annotations and a shallow boundary. Submodule contents require review in their own repositories. This check covers local refs and reflogs only. Confirm all intended publication refs are present before running it.

The working-tree scanner checks each assignment on a line and reports the rule category without copying arbitrary variable names. Unreadable regular files stop the scan. Sensitive link names are flagged without traversing links. A real Windows directory junction was verified outside the sandbox. File symlink creation was denied on this Windows host and still requires a successful run on a capable host. Treat paths as potentially sensitive when sharing logs.

## Repository and supply chain

- [ ] Scan the working tree and all Git history for API keys, tokens, passwords, private keys, certificates, customer data and accidentally committed local databases. Remove exposed secrets and rotate them; deleting a file in a later commit does not remove a secret from history.
  - [x] Current working-tree preflight on 2026-12-13: `node scripts/security-preflight.mjs` returned clean; this is only a heuristic preflight.
  - [ ] Repeat all three scans against the final release candidate and review the published history, including binary files and any skipped entries.
- [ ] Review `.gitignore`, sample environment files, seed/demo fixtures, logs and build artifacts for sensitive data or unsafe defaults.
  - [x] Static config review on 2026-12-13: `.gitignore` and `.dockerignore` exclude environment files and local SQLite data; `.env.example` contains blank credentials/placeholders; Compose publishes only on host loopback; the container runs as the non-root `node` user and now prunes development dependencies after its build. A package-boundary regression passes. Docker build/Compose runtime evidence and the broader fixture/history review remain open.
- [ ] Run dependency vulnerability and malware checks against the locked production and development dependency graph; review direct and transitive findings and confirm lockfile integrity.
  - [x] On 2026-12-13, `pnpm audit --audit-level=high` found a high-severity route-guard/path-traversal advisory in the locked `@fastify/static@8.3.0` and moderate transitive advisories. Updated the API dependency to `@fastify/static@^10.1.12` (compatible with the project's Fastify 5 line) and refreshed the lockfile; it now resolves `glob@14.0.9` and `minimatch@11.0.12`. A repeat `pnpm audit --audit-level=high` reports `No known vulnerabilities found`. Full tests, strict TypeScript and the web production build passed after the update. This is the package vulnerability audit only; malware scanning, full lockfile/supply-chain review and release-commit evidence remain open.
- [ ] Review the provisional [`dependency/license inventory`](docs/dependency-license-inventory.md), resolve entries without local metadata, then generate final third-party notices and verify licenses against the selected project license and distribution model.
- [ ] Review GitHub Actions, pinned actions, permissions, token scope, artifact handling and pull-request behavior for supply-chain risks.
  - [x] CodeQL v4.39.5 and Dependency Review v5.0.1 are pinned to verified full release commit SHAs; see the static workflow review below. Actual GitHub execution and report review remain open.
  - [x] Static workflow review on 2026-12-13: CI and dependency-audit workflows use `contents: read`; Dependency Review adds only `pull-requests: read`; CodeQL adds `security-events: write` and skips fork pull requests. Checkouts disable persisted credentials, the audit install disables lifecycle scripts, and no workflow publishes or deploys artifacts. No additional issue found in the local workflow definitions; actual GitHub runs and report review remain open.

## Identity, authorization and tenant boundaries

The 2026-12-13 PostgreSQL order integration passed on 16.16. Two concurrent requests for the same remaining stock produced one committed order and one conflict. The suite checked rollback of earlier lines and a newly created customer, replay and key conflicts, denied warehouse access, filtered serial selection, and tenant isolation on the six new tables. The runtime cannot change on-hand quantities. The follow-up integration verified competing cancellation and allocation, single release of serial units, and denial of cancellation after a pick confirmation.

The 2026-12-13 PostgreSQL integration verified forced RLS on customers, customer creation replay records, orders and lines. Unfiltered reads under a different tenant returned no rows. The runtime role could neither delete customers nor directly mark orders shipped. Cross-tenant customer and product references failed foreign-key checks. A failed customer audit write rolled back the edit. Customer creation replay records contain contact data and require the same retention review as the directory.

The 2026-12-13 PostgreSQL 16.16 route integration passed with the restricted runtime role. It verifies filtered manager rosters, session revocation after grants change, cross-tenant location hiding and login invalidation when an administrator resets the password between initial credential lookup and session creation. The test inspects the session table for unintended active sessions and verifies successful login and logout with the replacement password.

Local evidence from 2026-12-13 covers the built login shell and assets over loopback HTTP, anonymous inventory denial, Host/Origin checks on static routes, and Secure cookie configuration for TLS termination. Module summary commands reload the active actor and check current permissions. A real TLS proxy and signed-in browser review remain open.

- [ ] Trace every authenticated API route and verify authentication, tenant scoping, warehouse view/edit grants, role checks and approval rules are enforced server-side.
  - [x] Local regression coverage added for warehouse-manager roster scoping, filtered shared-user grants, read-only customer names by viewable-order warehouse, customer contact visibility by editable-order warehouse, and supplier-contact visibility by procurement permission plus warehouse edit. Order writers with edit access intentionally search tenant-wide customer names to place new orders. These targeted SQLite tests pass; the full route audit and PostgreSQL/RLS evidence remain open.
- [ ] Exercise IDOR attempts by changing tenant, user, warehouse, product, order, task, job, module and audit identifiers; verify reads, writes, exports and replays cannot cross the caller's scope.
- [ ] Review password storage, login throttling, session expiry/revocation, CSRF, cookie flags, origin/host checks, account lifecycle and recovery/setup flows.
  - [x] Local PostgreSQL 16.16 concurrency regression on 2026-12-13. Two API processes sharing one database admitted five failed attempts from one address and returned 429 on five more. Another tenant remained accessible. Separate connection pools tested login and recovery for one account across different addresses. Production proxy handling and load tests remain open.
- [ ] Verify dangerous actions require the intended human confirmation and are audit logged, including tenant provisioning, destructive resets, imports, replay and AI/workflow writes.

## API, data and browser attack surface

- [ ] Review all request schemas and bounds, SQL statements, transaction boundaries, file/import handling, CSV output, path handling and error responses for injection, traversal, resource exhaustion and information leaks.
- [ ] Test XSS/HTML injection, CSRF, SSRF, request smuggling/host confusion, CORS/Origin bypass, rate-limit bypass and security-header behavior, including the actual reverse-proxy/TLS deployment.
  - [x] Local single-hop proxy checks on 2026-12-13 with Node HTTPS and a temporary certificate. The client verified the test certificate and hostname. Login and logout cookies had Secure, logout required CSRF and client-supplied forwarding values did not change the rate limit. See [deployment checks](docs/reverse-proxy.md). Actual network boundaries, TLS policy and proxy configuration remain open.
- [ ] Verify secrets and credentials are redacted from logs, audit records, errors, worker payloads, connector retries and dead-letter views.
- [x] Local evidence on 2026-12-13 covers encrypted IndexedDB payloads, interrupted migration, per-scope key removal, Chrome offline count replay and logout cleanup. Same-origin code can use the stored keys. Additional Chrome coverage checks a simulated API outage followed by real SQLite revocation or shortened expiry. The test verifies removal of the local identity, snapshot, key and pending count, with no count posted. A separate two-tab Chrome scenario covers cancellation, confirmed logout and switching to a viewer without warehouse access. Concurrent additions and updates abort stale deletion decisions in the IndexedDB test. Physical shared-device policy coverage remains open.
- [x] On 2026-12-15 the [two-tab Chrome tests](tests/helpers/session-browser.js) exercised offline expiry, server revocation during a delayed reconnect, and password rotation with and without cross-tab notifications. Expiry and revocation locked both tabs in place and cleared the cached snapshot, key and pending count. After password rotation the old tab locked without erasing the renewed session's count. The [runner](tests/offline-browser.test.mjs) verified no count request reached the server in these cases. The [storage test](tests/helpers/offline-browser.mjs) also checked that a retired reconnect cannot provision a replacement key. These tests use isolated profiles and simulated transport failures. They do not establish device-level data erasure or background behavior on physical phones.
- [x] On 2026-12-15 the [Chrome session scenarios](tests/helpers/session-browser.js) covered failed IndexedDB reads and deletes, a failed cleanup marker write, cancellation, lost connectivity during logout, verified server logout and subsequent same-account login with a queued count from another tab. The [runner](tests/offline-browser.test.mjs) checked that no stale count was sent. When cleanup cannot be recorded, the browser profile still requires manual clearing before reuse.
- [ ] Inspect browser storage and offline queues for sensitive-data exposure, shared-device cleanup, stale-session behavior, replay authorization and conflict handling.

## AI, plugins, scripts and deployment

- [ ] Test prompt injection and tool misuse; confirm AI providers cannot exceed the authenticated user's permissions or perform unapproved mutations.
- [ ] Review connector, module, plugin, agent-tool and future Python/script execution boundaries for arbitrary code execution, filesystem/network escape and secret access.
- [ ] Verify startup defaults, bind addresses, Docker permissions, exposed ports, volume mounts, health endpoints, migrations, backup/restore and production error/debug settings.
- [ ] Verify the production database isolation design, including PostgreSQL row-level security and tenant-context handling, with real database integration tests before claiming multi-tenant production readiness.

## Required evidence to close the gate

On 2026-12-13, `node scripts/test-postgres-local.mjs --full` ran 308 tests with PostgreSQL 16.16 on Windows. 307 passed, zero failed, and the file symlink test skipped due to OS permissions. The live test used a separate non-superuser runtime role with no RLS bypass. It exercised migration replay, scoped catalog and identity operations, denied cross-tenant access, concurrent warehouse permission changes, audit/outbox and immutable movement evidence. The server stopped after testing. End-to-end PostgreSQL API and worker verification is still pending.

- [ ] Run the complete test suite, strict type check, production build, dependency audit, secret/history scan, static analysis and applicable dynamic/API security tests on the release commit.
  - [x] Local pre-release baseline on 2026-12-13 after the Brain repository-boundary increment (not release-commit evidence): `node --import tsx --test tests/*.test.mjs` — 303 tests, 301 passed, 0 failed, 2 environment skips (live PostgreSQL database unavailable; symlink creation not permitted); direct strict TypeScript check and Vite production build passed (777.61 kB largest chunk); `node scripts/security-preflight.mjs` found no obvious secrets or sensitive working-tree artifacts. The history scanner cannot run without reachable commits; Docker/PostgreSQL/CodeQL/OSV and a Git remote are unavailable in this checkout. `pnpm exec` is blocked by a Windows sandbox symlink error.
- [ ] Triage every finding by severity. Fix all critical/high findings; document and explicitly accept any remaining lower-severity risk with owner and follow-up issue.
- [ ] Rerun tests/scans after fixes and attach results to the release notes or review record.
- [ ] Confirm `SECURITY.md` gives a working private vulnerability-reporting path and a response process before publishing.

Do not treat an empty scanner report as proof that the application is secure. This gate records a structured review; it is not a security certification or penetration-test claim.
