<p align="center">
  <img src="docs/squirrel-aurora.svg" width="100%" alt="Squirrel by LeafyPaw · Our squirrel carries a parcel under the northern lights">
</p>

<p align="center">
  <a href="#schnellstart">Schnellstart · Quick start</a> ·
  <a href="#lass-deinen-agenten-einrichten">Einrichtung per Agent</a> ·
  <a href="https://leafy-paw.com/squirrel/">Landing page</a> ·
  <a href="https://leafy-paw.com/squirrel/demo/">Live demo</a> ·
  <a href="apps/android/README.md">Android preview</a> ·
  <a href="#meet-squirrel-brain">Squirrel Brain</a> ·
  <a href="#see-it-in-action">Demos</a> ·
  <a href="docs/user-guide.md">User guide · Anleitung</a> ·
  <a href="docs/api.md">API</a> ·
  <a href="docs/agent-tools.md">Agent tools</a> ·
  <a href="clients/python/README.md">Python</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="#support-squirrel">Support Squirrel</a>
</p>

# Squirrel

**Open source · [MIT License](LICENSE)** · [Deutsch zum Einstieg](#schnellstart)

> **Development preview** · Try Squirrel with sample data on a trusted local machine. Production deployment and physical device checks are still in progress. [Security policy](SECURITY.md#report-a-vulnerability-privately) · [Release scope](docs/release-1.0.md) · [Release checklist](RELEASE_SECURITY_CHECKLIST.md)

## Lass deinen Agenten einrichten

Du nutzt einen KI-Agenten, der auf deinem Rechner Programme installieren und starten kann? Kopiere diesen Auftrag in seinen Chat. Du kannst ganz normal antworten, zum Beispiel „Nur auf meinem PC, mit Beispieldaten, erst mal ohne KI“.

```text
Richte Squirrel für mich vollständig ein.
Projekt: https://github.com/JekoDev/Squirrel
Lies zuerst docs/agent-setup.md im Projekt und führe die Einrichtung selbst durch.
Frag mich in einfachen Worten immer nur eine Sache auf einmal. Empfiehl mir
eine passende Option. Richte auf Wunsch Gemma 4 E2B lokal ein und stelle
die Apps für meine Geräte bereit. Lass mich Passwörter selbst eingeben.
Wenn ich online arbeiten möchte, installiere Squirrel per SSH auf meinem
Server. Starte mit scripts/setup-remote.mjs und --preflight. Übernimm die externe
Prüfung. Richte PostgreSQL, Domain, Firewall und HTTPS ein. Verwende
--prepare und lass mich das erste Konto privat anlegen. Prüfe von außen,
ob die Anmeldung erreichbar und der Bestand für Besucher gesperrt ist.
Teste, was funktioniert, öffne Squirrel und zeig mir an einem Beispiel,
wie ich damit arbeite und wie ich es morgen wieder starte.
```

**Für deinen Server** kannst du einfach ergänzen „Bitte online unter lager.meinefirma.de einrichten. Mein SSH-Zugang heißt lager. Frag mich, falls dir ein Zugang fehlt.“ Ersetze Adresse und Namen durch deine Angaben. Passwörter und Schlüssel bleiben bei dir. Der Agent startet die [Installation per SSH](docs/server-wizard.md#installation-per-agent-und-ssh) auf deinem Rechner, begleitet dich beim privaten Admin-Login und prüft anschließend HTTPS und den Schutz des Bestands von außen.

Der Agent kann mit dem Browser starten und später die Windows-App oder die Android-Apps ergänzen. Gemma ist freiwillig. Für die Vorschau reichen Beispieldaten. [Was der Agent prüft](docs/agent-setup.md)

<details>
<summary>Copy the setup prompt in English</summary>

```text
Set up Squirrel for me from https://github.com/JekoDev/Squirrel
Read docs/agent-setup.md first and perform the setup yourself.
Ask one simple question at a time and recommend a suitable option.
Offer local Gemma 4 E2B and prepare the apps I want for my devices.
If I choose online access, use scripts/setup-remote.mjs over SSH with --preflight, then --prepare, PostgreSQL,
DNS, firewall and HTTPS. Let me create the first account privately.
Verify the site and anonymous inventory restrictions from outside the server.
Let me enter passwords privately. Test the setup, open Squirrel and
walk me through my first task and how to start again tomorrow.
```

</details>

## Schnellstart

**Du möchtest Squirrel auf deinem Windows-PC ausprobieren?** Du brauchst beim ersten Start Internet und einen Browser. Du musst keine Befehle eintippen. Für den Test reichen Beispieldaten. Bitte verwende noch keine echten Kunden- oder Firmendaten.

1. **Einmal vorbereiten.** Installiere [Node.js für Windows](https://nodejs.org/de/download) mit dem Windows-Installationsprogramm. Wähle die LTS-Version ab 24.13 und behalte die vorgeschlagenen Einstellungen bei. Falls sie bereits installiert ist, geht es direkt weiter.
2. **Squirrel herunterladen.** Klicke oben auf dieser GitHub-Seite auf den grünen Knopf **Code** und dann auf **Download ZIP**. Öffne deinen Ordner **Downloads**. Klicke mit der rechten Maustaste auf die geladene ZIP-Datei und wähle **Alle extrahieren**. Wähle einen eigenen Ordner, den du behalten möchtest.
3. **Starten.** Öffne den entpackten Ordner und doppelklicke auf **Squirrel starten.cmd**. Windows blendet manchmal die Endung „.cmd“ aus. Lass das Fenster geöffnet. Beim ersten Mal lädt Squirrel noch einige Dateien. Wenn „Squirrel ist bereit“ erscheint, öffnet sich dein Browser. Falls das ausbleibt, klicke auf [Squirrel auf diesem PC öffnen](http://127.0.0.1:32741).
4. **Dein Konto anlegen.** Klicke auf **Weiter**. „Erweitert“ kannst du geschlossen lassen. Lass den Haken bei **Beispieldaten anlegen** gesetzt. Trage deinen Namen ein, wähle einen Benutzernamen ohne Leerzeichen und gib dein eigenes Passwort mit mindestens 12 Zeichen zweimal ein. Merke dir Benutzernamen und Passwort. Klicke auf **Konto erstellen**.
5. **Geschafft!** In der **Lagerübersicht** siehst du vier Artikel und insgesamt 123 Einheiten. Klicke auf **Bestand**, um dir die Artikel anzusehen. Unter **Erweitert · Apps und Zugriffsrechte** findest du Module, Benutzerrechte und Kontoschutz. Mit **Fertig** blendest du diese Hinweise aus.

**Feierabend?** Melde dich in Squirrel ab. Klicke in das Startfenster und drücke die Eingabetaste. Zum Weitermachen öffnest du wieder **Squirrel starten** im selben Ordner. Dein Konto und deine Daten liegen dort im Unterordner `.squirrel/quickstart`. Bewahre den Ordner auf. Ein frisch entpackter Download startet mit einer eigenen leeren Datenbank.

**Du siehst schon die Anmeldung?** Dann wurde bereits ein Konto eingerichtet. Gib deinen Benutzernamen und dein Passwort ein. Das Feld „Authenticator-Code“ bleibt leer, sofern du diese Funktion nicht aktiviert hast. Bei einer Windows-Sicherheitswarnung prüfe zuerst die Herkunft der Datei und deaktiviere keinen Schutz.

[Einrichtung ansehen](docs/screenshots/setup-mobile.png) · [Lagerübersicht ansehen](docs/screenshots/dashboard.png) · [Installation auf einem Server](#server-setup) · [Anleitung für Entwickler](#start-the-local-demo)

<details>
<summary>Quick start in English · Windows</summary>

Install [Node.js LTS for Windows](https://nodejs.org/en/download) version 24.13 or later. Choose **Code → Download ZIP** on GitHub, then **Extract All**. In the extracted folder, double-click **Squirrel starten.cmd**. Keep the window open. The first run downloads dependencies and opens [Squirrel on this computer](http://127.0.0.1:32741).

Select **Continue**, leave **Advanced** closed and keep **Include sample data** checked. Enter your name, a username without spaces and a password of at least 12 characters twice. Select **Create account**. You should see four products and 123 units. Use sample data during preview. Sign out and press Enter in the launcher window to stop. Reopen the same launcher to keep your data.
</details>

**Try the [live demo](https://leafy-paw.com/squirrel/demo/)** · Receive, transfer and reserve sample stock in your browser. Each tab has its own reset button. AI and external actions are disabled. [Sandbox guide](apps/web/demo/README.md) · [Build the site](apps/landing/README.md)

Where did those last three mugs go? **Squirrel** helps your team follow a delivery from the receiving dock to the shelf and out the door. Run it on your own server, open it in a browser and try a shift with sample stock.

| Why Squirrel? | What you can do |
| --- | --- |
| ✅ Stock you can trace | See what's on hand, what's reserved and which movements changed the balance. |
| ✅ Access by warehouse | Give a teammate view access at one site and permission to edit at another. |
| ✅ Help in English and German | Ask “How do I add a user?” and get instructions for your role, even without a model. |
| ✅ Local AI without per-request API fees | Connect **Squirrel Brain** to a model on your own machine. Review a proposed product before saving it. |
| ✅ Work through a connection drop | Queue supported warehouse tasks on a prepared device. Reconnect to sync and review conflicts. |

## Meet Squirrel Brain

Try the built-in help first. For product drafts, [download Gemma 4 E2B via Ollama](https://ollama.com/library/gemma4:e2b) and follow the [local setup guide](docs/brain.md). With a local model and remote access disabled, Brain sends no prompts to a hosted model provider. You supply the hardware and power. The core warehouse workflows also run without AI.

![Warehouse overview showing four active SKUs, 123 units on hand, one open order and the latest movements](docs/screenshots/overview.png)

## See it in action

[![Squirrel Brain shows the help answer and an unsaved Pine Mug draft for SKU PINE-042](docs/screenshots/brain-product.png)](https://leafy-paw.com/squirrel/brain-product.mp4)

**[Watch the 25-second Brain demo · MP4](https://leafy-paw.com/squirrel/brain-product.mp4)**

Ask where to add a user, then ask for a new product. The help catalog answers the first question. Gemma 4 E2B Q4_K_M running locally in llama.cpp prepares the Pine Mug draft. Check the reorder point of 5 and safety stock of 2 before selecting **Create product**. [Compare local model tests](BENCHMARKS.md).

| Find stock across two locations | Preview a human approval |
| --- | --- |
| [![Inventory lookup for the Forest Moss Planter](docs/screenshots/local-stock.png)](https://leafy-paw.com/squirrel/find-stock.mp4) | [![Stock count workflow paused at the approval step](docs/screenshots/workflow-editor.png)](https://leafy-paw.com/squirrel/stock-review.mp4) |
| [Watch the 8-second MP4](https://leafy-paw.com/squirrel/find-stock.mp4) · Ask Squirrel Brain for `Stock SKU MOSS-001`. The built-in lookup shows 45 on hand, 3 reserved and 42 available. | [Watch the 12-second MP4](https://leafy-paw.com/squirrel/stock-review.mp4) · Compare the stock count variance with the text `0`. The sample variance is `-1`, so the preview waits for human approval before notifying anyone. |

All three clips are silent and show the running app with sample data. To watch offline, open the MP4 files in the [recordings folder](docs/recordings/) of your downloaded project.

<details>
<summary>First run and mobile views</summary>

<p align="center">
  <img src="docs/screenshots/first-run.png" width="67%" alt="First setup step with optional advanced settings">
  <img src="docs/screenshots/mobile-stock.png" width="26%" alt="Warehouse overview at a mobile viewport width of 390 pixels">
</p>

[Sign in](docs/screenshots/login.png) · [Mobile setup](docs/screenshots/setup-mobile.png) · [Mobile navigation](docs/screenshots/navigation-mobile.png)

</details>

## Support Squirrel

Squirrel is free to use. If it saves you a few trips across the warehouse, you can treat our little helper to a coffee. Every contribution is optional. A star, a bug report or a good idea helps too.

☕ **[Buy Squirrel a Coffee](https://buymeacoffee.com/leafypaw)**

## Server setup

**Du hast einen eigenen Server?** Der Server-Assistent richtet Squirrel auf einem neuen, privaten Testserver ein. Für einen ersten Blick genügt der [Windows-Schnellstart](#schnellstart). Verwende auch auf dem Testserver nur Beispieldaten.

1. Lass auf dem Server **Docker mit Compose v2** und **Node.js ab 24.13** bereitstellen. Lade den entpackten Projektordner in einen privaten Ordner außerhalb des öffentlich zugänglichen Webverzeichnisses. Verwende eine frische Kopie ohne lokale Daten und Zugangsdaten.
2. Öffne in diesem Ordner ein privates Terminal und gib `node scripts/setup-server.mjs` ein. Der Assistent erzeugt getrennte Zugangsschlüssel und richtet PostgreSQL, Squirrel und den Hintergrunddienst ein. Die private Datei `.env.squirrel-wizard` gehört zur Installation. Sichere sie getrennt von der Datenbank.
3. Öffne auf dem Server [Squirrel einrichten](http://127.0.0.1:3001). Bei einem entfernten Server lässt du den Zugang zuerst über einen [SSH-Tunnel](docs/server-wizard.md) herstellen. Kopiere den angezeigten privaten Einrichtungscode ins Formular. Lass **Erweitert** geschlossen und wähle **Weiter**. Lege dein erstes Konto an.
4. Führe `node scripts/setup-server.mjs` nach der Kontoerstellung erneut aus. Der Assistent überprüft die Einrichtung und entfernt den ersten Zugangscode. Melde dich anschließend an.

Der Server bleibt zunächst privat. Wenn du ihn auch unterwegs erreichen möchtest, kann dein Agent anschließend den [Online-Zugang mit eigener Domain und HTTPS](docs/server-wizard.md#online-zugang) einrichten. Für den Testbetrieb genügen Beispieldaten.

## Start the local demo

Copy `.env.example` to `.env` to configure the local server, worker or optional model provider. `pnpm dev`, `pnpm start` and `pnpm worker` load `.env` when present; environment variables already set by the shell take precedence.

Requirements: Node.js 24.13+ and pnpm 11.25+. Docker is not needed for the local SQLite demo.

    pnpm install
    pnpm dev

Open http://127.0.0.1:5173. Vite forwards API requests to 127.0.0.1:3001. Create your first administrator with a password of at least 12 characters. There are no default credentials.

On the second setup screen, keep **Include sample data** selected to try the walkthroughs with four products, five locations and a reserved order. Clear it to start empty and create your first warehouse in **Catalog**. The local SQLite demo defaults to samples, while PostgreSQL starts empty by default. This one-time choice takes effect when the first account is created. Restarting keeps the workspace intact. SQLite stores it in `.squirrel/demo.sqlite`.

The demo binds only to localhost. Do not expose it to a LAN, public network or real warehouse data. The default database seeds one tenant; the local API can also serve other tenants that were provisioned in the database before startup.

## PostgreSQL with Compose

Follow the [PostgreSQL Compose setup](docs/postgres-migrations.md#local-postgresql-compose-stack) to build the UI, initialize an isolated PostgreSQL 16 volume and start the API and worker. The setup helper generates separate credentials and refuses to overwrite an existing file.

## Docker Compose demo

Copy `.env.example` to `.env`, then run:

    docker compose up --build -d

For Docker Compose, set `SQUIRREL_BOOTSTRAP_TOKEN` in `.env` before starting and open http://127.0.0.1:3001 to create the first admin. Generate the token locally.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Enter the same value in the first-admin setup form when prompted. Compose starts the API and worker, publishes the API only on localhost, and keeps SQLite data in the persistent `squirrel-data` volume. Compose opts into the API's container-only wildcard listener; the host port remains bound to `127.0.0.1`. Bootstrap requires the token in container mode because the container's socket peer is not the host's loopback address. If the token is absent, the API and health check still start, but first-admin setup stays disabled. Do not reuse `SQUIRREL_CONTAINER_MODE` to expose the service to a LAN. Set `SQUIRREL_HOST_PORT` in `.env` to choose another host port. Stop the demo with `docker compose down`; the data volume remains. Removing the volume with `docker compose down -v` deletes the database.

Use `docker compose logs -f api worker` to follow service logs. Back up the container database to its persistent volume with `docker compose exec api corepack pnpm db:backup -- /data/squirrel-backups/demo.sqlite`. To restore a backup from that volume, stop both services and run:

    docker compose stop api worker
    docker compose run --rm --no-deps api corepack pnpm db:restore -- /data/squirrel-backups/demo.sqlite --confirm-restore
    docker compose up -d

This Compose profile is for local evaluation; production deployment hardening is still open.

The test suite runs the [Python client](clients/python/README.md) against a temporary API. Install Python 3.10+ for tests. The app itself runs without Python.

    pnpm check
    pnpm test
    pnpm build
    pnpm start
    pnpm worker

Use `pnpm worker --once` to process at most one batch and exit. The standalone worker also supports [one PostgreSQL tenant per process](docs/postgres-migrations.md#standalone-postgresql-worker). See [PostgreSQL API setup](docs/postgres-migrations.md#postgresql-api-startup) for the opt-in profile. The default compose.yaml uses SQLite.

`pnpm start` runs the API on localhost. Run `pnpm build` first to build and serve the web UI from the API process. Run `pnpm worker` in a separate terminal to consume outbox events, execute active local workflows and process due approval-expiry or interval-trigger jobs. API and worker must use the same `SQUIRREL_DB_PATH`; the default is `.squirrel/demo.sqlite`. `SQUIRREL_WORKER_POLL_MS` optionally sets the worker poll interval (250–10,000 ms). `SQUIRREL_TENANT_ID` optionally chooses the default tenant for the first-run screen; authenticated requests use the tenant attached to the session. Tenant provisioning is disabled by default; setting `SQUIRREL_TENANT_PROVISIONER_IDS` to a comma-separated allowlist enables an admin form to create a tenant and its initial admin atomically. API Host requests are limited to loopback names by default; configure `SQUIRREL_ALLOWED_HOSTS` for custom hostnames and exact `SQUIRREL_ALLOWED_ORIGINS` exceptions for reverse-proxy setups. This does not enable CORS. Local SQLite tenant routing remains demo evidence only; Production multi-tenant operation and deployment validation remain open.

## Squirrel Scanner preview

Open `/scanner/` on your HTTPS installation or install the [separate Android preview](apps/android/README.md). Scan a product and a shelf label to check stock. Authorized staff can submit counts for review, including after reconnecting. [Mobile screenshot](docs/screenshots/scanner-mobile.png) · [Browser dependency notices](apps/web/vite.config.ts) are generated in `apps/web/dist/THIRD-PARTY-NOTICES.txt`.

## Windows desktop preview

The [Windows x64 client](apps/desktop/README.md) opens a trusted Squirrel server in WebView2. Private browsing is the default. You can remember a session on a personal device. The preview supports manual ZIP updates. Signed packages are pending.

## Offline use

Build and serve the web app, then open it online via localhost or HTTPS. Sign in, wait for the inventory to load and allow the service worker to finish installing. A first visit requires connectivity. The production build pins the HTML, styles, JavaScript and icons together by content hash. Close all Squirrel tabs after an upgrade to activate a waiting version. The development server does not register the worker.

Offline stock changes require both a role that can change stock and edit access to that warehouse. An assigned pick alone grants no access. Sync pending work before planned permission changes. A disconnected device learns of revocation when it reconnects. At that point the app discards unsent work from the revoked session and requires a new login. Local expiry also locks the device.

Receiving and putaway can be queued separately. Reconnect for quality inspection before putting accepted goods away. For assigned serial picks, enter the reserved serial before scanning the source and dispatch locations.

If you change your password or authenticator in one tab, other tabs using the previous session must verify the new session online. Use **Retry** in an older tab after reconnecting. The previous tab’s deadline cannot extend access or erase pending work from the renewed session. An active tab that learns of revocation also locks other tabs in the same browser profile. A suspended tab checks again when it resumes.

On a previously signed-in device, reload the root page during an outage to open the last available inventory snapshot (up to eight hours old). **Reconnect before the session deadline shown in offline mode.** A temporary outage preserves unsent tasks. Session expiry or confirmed revocation clears the local snapshot, encryption key and unsent tasks. A device without a connection cannot learn of remote revocation until it reconnects. A closed or suspended application can only run cleanup when next active. The server rechecks the session and stock version during sync. A discrepancy still needs approval. Sign-out checks all four queues for this account across tabs. Cancelling keeps the session and its unsent tasks. If another tab changes a pending entry during confirmation, sign-out stops and requires another review. Review the sync queue before clearing browser storage. Clearing site data can remove unsent actions. Use a trusted device. IndexedDB snapshots and queued payloads are encrypted using WebCrypto. Tenant, user and row identifiers remain visible. A non-exportable key resides in the same browser profile. Scripts running on the same origin can use it. If protected storage fails, keep the profile intact and resolve the warning before signing out.

**Shared devices.** If the browser cannot read or erase offline storage, you can still end the server session after a separate warning. Cancel if you need to recover unsent work. Wait for the sign-out confirmation. Keep the device private until storage is accessible again and cleanup succeeds. Squirrel retries deferred cleanup before restoring offline access, even for the same account. If the browser could not save the cleanup request, clear site data before reuse. Both cleanup and clearing site data discard unsent work. [Shared-device guide](docs/user-guide.md#sign-out-on-a-shared-device--auf-einem-gemeinsam-genutzten-gerät-abmelden)

## Reverse proxy

For a single HTTPS terminator, follow the [proxy deployment and verification guide](docs/reverse-proxy.md). Complete local bootstrap first. Setting `SQUIRREL_TRUSTED_PROXY_IPS` restricts traffic to the configured peers with one client address and an explicit HTTPS origin. Keep the backend isolated. Run the TLS integration tests with OpenSSL on PATH.

## Local database backup and restore

Administrators can review the size of their workspace under **Users → Reset workspace → Review workspace data**. An optional [local maintenance service](docs/workspace-reset.md#lokalen-wartungsdienst-aktivieren) can create an encrypted archive for that workspace and verify recovery in isolation. This briefly pauses writes to the selected workspace. The service is disabled by default. Reset and live workspace recovery are still pending.

For PostgreSQL, [stream an encrypted backup](docs/encrypted-backups.md#postgresql-custom-dumps) with `pnpm db:backup:postgres -- <file.sqbak>` using a local PostgreSQL client or add `--compose squirrel-postgres` for the default stack with its environment loaded. The local [encrypted recovery drill](docs/postgres-migrations.md#application-cutover-drill) checks a separate project with the source stopped.

`pnpm db:backup` creates a timestamped backup under `.squirrel/backups/`. You can supply a destination with `pnpm db:backup -- ./.squirrel/backups/before-upgrade.sqlite`. The command snapshots the SQLite database with `VACUUM INTO` and verifies SQLite integrity, foreign keys and Squirrel's required tables before reporting success. It does not overwrite an existing backup.

For [encrypted backups](docs/encrypted-backups.md), provision a separate backup key and run `pnpm db:backup -- --encrypted`. This produces a verified `.sqbak` archive. The default `.sqlite` path remains plaintext.

To restore in place, stop both the API and worker, then run `pnpm db:restore -- <backup.sqbak> --confirm-restore` or supply a closed SQLite snapshot. Set `SQUIRREL_DB_PATH` to the intended destination. For a replacement installation follow the [generation and recovery instructions](docs/encrypted-backups.md) before restoring. Restore checks the backup, checkpoints the target database and refuses to replace it if the file still appears open. It revokes sessions and saved recovery codes, isolates obsolete offline work and holds unfinished jobs for review. Existing installations retain a plaintext `.pre-restore-*.sqlite` safety copy and the displaced database beside the live file. Protect this directory separately.

### Ask for directions

Try **How do I add a user?** or **Hilfe: Benutzer anlegen** in Squirrel Brain. Recognized help requests use the [bilingual guide](docs/user-guide.md) on your Squirrel server, even without an AI provider. The question mark in the top bar opens the same topics.

## Inventory diagnostics and module starter

`pnpm inventory:check` runs a read-only reconciliation against `SQUIRREL_DB_PATH` (or `.squirrel/demo.sqlite`). It compares movement history with aggregate and lot-level on-hand, checks aggregate/lot balance agreement, and compares active reservations with reserved projections. Exit code 0 means no mismatch was found; exit code 1 means mismatches were reported; exit code 2 means the database could not be checked. It never repairs or changes stock. An authenticated admin can also preview projection repairs by sending an empty JSON object (`{}`) to this endpoint.

```http
POST /api/v1/admin/inventory/projections/rebuild
```

Applying a safe repair requires `{ "apply": true, "confirmation": "REBUILD INVENTORY PROJECTIONS" }`; the server validates source identities, endpoint shapes, leaf locations and balances, changes only derived aggregate/lot tables, and audits the repair with its outbox event in the same transaction. It refuses to modify ambiguous or impossible history. The repair endpoint supports SQLite and PostgreSQL. Production recovery drills remain open.

Create and verify a dashboard card from the repository root.

```sh
pnpm module:create --module-id acme.inventory.open-orders --name "Open orders" --name-de "Offene Aufträge" --metric openOrderCount
pnpm module:test modules/acme.inventory.open-orders
```

The starter includes bilingual labels, configuration and data schemas, a test fixture and usage examples. The test runs against a temporary database. Restart the API, enable the card in Module Library as an admin and add it in Studio. See the [module contract](MODULE_SPEC.md).

## What works

<details>
<summary>Warehouse operations, audit trail, approvals and modules</summary>

- Seeded product catalog, warehouse locations and opening stock.
- Admins and warehouse managers can add products and operational locations. Product name, category, reorder point, safety stock, optional maximum stock and lot rotation are versioned and editable; SKU and unit stay fixed. A configured maximum is the replenishment target after projected stock falls below reorder point plus safety stock. Location names can change, while codes and types stay fixed. Stocked products/locations and the last required receiving/shipping locations cannot be deactivated.
- Receive goods into a receiving location by scanning its exact location code, then scan the source and any quarantine destination during QC. Admins and warehouse managers can accept, hold or reject quantities; pending stock is blocked from transfer and reservation, and held/rejected quantities move to quarantine. A held quantity can later be released as accepted or rejected after scanning its quarantine source and, when released, receiving destination.
- Accepted quantities create auditable putaway tasks. Squirrel suggests an active destination with a deterministic same-SKU/least-mixed/storage-first rule; operators scan both the receiving source and destination, can change the target, move partial quantities and complete expired lots only into quarantine. Internal transfers verify both source and destination scans and advance matching tasks. The migration backfills accepted receipts and hold releases that remain at a receiving location.
- Create a minimal supplier record and purchase order, then scan the receiving location and receive all or part of an order line with lot/expiry tracking. Each receipt updates stock, the PO line, its status and a pending inspection in one idempotent transaction; a fully received PO does not imply QC acceptance. Admins and warehouse managers can edit open or partially received POs with version checks and cancel them; received quantities remain in history, received lines cannot be repurposed or reduced, and cancelled POs reject further receipts. They can also record a PO-linked advance shipment notice with expected arrival/tracking details and optional carton/handling-unit package trees; marking a notice arrived does not book stock, so physical goods still use the scanned receipt flow.
- After inspection acceptance, transfer/put away stock, create an order with up to 20 product lines, optionally allow backorders, scan every source bin used plus the shipping staging location to confirm picks, pack picked quantities, and select packages for full or partial shipment.
- Pack picked quantities into order packages with unique per-order codes, preserve exact serial identities, void a packed package with a reason, and explicitly select packed packages for partial shipment.
- Scan the selected location to record a physical count. Non-zero adjustments wait for approval by an admin or warehouse manager and are blocked if the lot balance changed before review; rejection leaves a durable audit record without changing stock.
- Record a batch code and optional expiry at receipt; lot identity follows stock through reservation, pick, shipment and lot-specific counts. Each product can use FEFO, FIFO or LIFO; expired stock is excluded from availability and normal picking under every policy.
- Keep pre-existing demo balances during startup migration by assigning them the explicit `LEGACY-UNTRACKED` batch with unknown expiry.
- Review balances, reservations, orders and append-only movement history.
- Store audit-backed domain events transactionally in a local outbox. The separate worker uses leases, bounded retries and dead-letter state to run exact-event and fixed-interval workflows without AI; admins can inspect and replay event deliveries and scheduled jobs through the UI/API with an audited reason.
- Persist approval-expiry and interval workflow ticks in a separate SQLite queue with due-time scheduling, idempotency, leases, bounded retries and cancellation. The worker recovers pending approval jobs during migration and safely completes stale jobs as no-ops.
- Manage versioned workflow definitions through the API, dry-run them without writes, pause on human approval, and persist the resulting run and in-app notification.
- Export movement history as CSV.
- EN/DE language toggle for the main workflows.
- Idempotency for posted WMS operations.
- Partial pick confirmations move reserved stock into dispatch staging; partial shipments consume only picked stock and leave the remainder reserved.
- First-run creation of one admin account, password-hashed local accounts and revocable 12-hour sessions.
- Server-side route permissions for admin, warehouse manager, operator and viewer roles, combined with per-account warehouse view/edit grants. Admins can create accounts, assign warehouse access, change roles and activate/deactivate accounts. Reads are filtered and writes are checked at the API boundary; new non-admin accounts start with no warehouse grants. Employees can request access, and admins or assigned warehouse managers can decide requests.
- A local module library with a declarative stock overview card and read-only stock data action; manifest schemas, permissions, dependencies and the fixed renderer are validated by the host.
- Admin Studio can add, remove, move and resize approved overview cards with keyboard-operable controls. Desktop, tablet and mobile placements can be edited and previewed independently, with vertical stacking as the narrow-screen default. The API validates module configs and each grid, uses optimistic version checks, keeps immutable draft/published revisions and restores earlier published layouts into a draft before they go live.

</details>

## Known limitations

<details>
<summary>Deployment constraints, account recovery, reporting and AI coverage</summary>

- Local demo uses SQLite through Node's experimental node:sqlite module. It can route among tenants already provisioned in the database and binds only to localhost; it does not run with PostgreSQL RLS or meet production multi-tenant requirements.
- Passwords use Node scrypt. All roles can change their own password after current-password verification. Admins can reset another account and revoke its sessions. Email recovery, OIDC/SSO, invitations and a configurable permission editor remain open.
- Five failed sign-ins in a 15-minute window block further attempts for the affected tenant and account, source address or account/address pair. A successful login clears the matching counters. Password changes, recovery, recovery-code management and authenticator management have separate windows. SQLite persists these counters locally. PostgreSQL API instances sharing one primary coordinate admission using transaction locks and database time. Use READ COMMITTED for the runtime role. Check the actual client addresses seen by the API before deploying behind a proxy. Shared addresses can cause multiple users to be limited together.
- Warehouse grants currently scope the local SQLite WMS routes and their dashboard/Brain inventory results. Product and supplier catalogs remain tenant-wide shared resources and can be changed only by admins or users with edit access to every warehouse. A general resource-policy engine, module/workflow scopes and deployment-specific RLS verification remain open.
- Inventory uses fixed thousandths of the selected unit. Serial identity is tracked across receiving, QC, putaway, transfer, cycle counts, reservation, picking, shipment and customer returns. Reports provides read-only lot/serial trace evidence scoped to warehouses the user can view; it does not place recall holds or notify customers, and it is not regulatory-grade genealogy. UOM conversion, formal inspection templates/sampling, supplier returns, warehouse-specific reorder policies, replenishment forecasting, scheduled automatic PO creation and valuation remain open. Purchase-order discrepancy reporting and rejected-stock disposal have basic audited local flows; basic reorder-point proposals are available.
- Product variants, multiple barcode identifiers/GS1 parsing and full partner records (beyond the minimal supplier directory) are not implemented. An optional manufacturer barcode and generated tenant-unique internal Code 39 label are separate; internal codes can be downloaded as SVG and are accepted by supported receiving/return paths. Location-code scans cover receipt destinations, transfer/putaway/QC sources and destinations, cycle counts, and pick sources plus shipping staging. Camera scanning uses browser `BarcodeDetector` in supported secure contexts; location-label registry, PDF/sheet labels and industrial printer/scanner integration remain open. Per-unit volume and operational leaf capacity in cm³ are enforced in the local demo, and Reports shows current known utilization with missing product volumes flagged. Weight, dimensions, shape and handling rules are not modeled.
- Order reservation is all-or-nothing unless a user explicitly allows a backorder; then eligible quantities are reserved and shortages can be retried manually after stock becomes available. Per-order pick tasks and packing into immutable packages are available, including selected-package shipment and serial identity checks. Pick waves, batch/zone picking, carrier labels/tracking and formal RMA/refund handling are not implemented. Basic customer returns enter receiving and require quality inspection.
- **Catalog → Allow duplicate product names** lets admins switch between warnings (default) and blocking new duplicates across the workspace. Type freely or pick a suggested name. Matching names show their SKUs. Archived products count too. PostgreSQL upgrades require migration 0049 and refreshed runtime and reset grants.
- **Account → QR sign-in for this workspace** lets administrators turn QR login on or off. It starts enabled. Outside a direct localhost connection, QR sign-in requires HTTPS or the configured trusted HTTPS proxy. Disabling it invalidates pending pairings and approvals, including after re-enabling. Password login and current sessions stay available. PostgreSQL upgrades require migration 0048 and refreshed runtime and reset grants. [Deutsch und Englisch](docs/user-guide.md#enable-or-disable-qr-sign-in--qr-anmeldung-aktivieren-oder-deaktivieren).
- **Account → Two-factor authentication** supports authenticator codes. The API needs a persistent SQUIRREL_TOTP_KEY (32 cryptographically random bytes encoded as 64 hex characters). Provision it through a secret manager, use the same value on all API instances, keep it out of Git and logs, and back it up separately from the database. PostgreSQL upgrades require migration 0033 and refreshed runtime grants. Without a key, enrollment is disabled. A missing or changed key blocks login to enrolled accounts. Restore the original key before starting the API after recovery. Use the [offline key rotation procedure](docs/authenticator-key-rotation.md) before changing an existing key.
- Set `SQUIRREL_MFA_POLICY` consistently on every API instance. The default `optional` lets users choose. The value `admin` requires the admin role to enroll across all tenants. The value `all` covers every role. Both mandatory modes require a key at startup. Existing sessions without the required factor lose online access. Plan supervised enrollment before rollout and verify recovery copies. A user who closes setup can sign in again to restart it. An enrolled account always needs its code, even after relaxing the policy.
- API clients must handle HTTP 202 from bootstrap or login as pending enrollment. No session is issued. Display the returned `enrollment.secret` privately, then submit tenant ID, username, password, `otp` and `enrollmentProof` (the returned `enrollment.proof`) to login within five minutes. Never log the challenge or persist it in browser storage.
- Enter the displayed setup key manually in an authenticator app using TOTP, SHA-1, six digits and a 30-second period. Keep an offline copy of this personal key separate from passwords and recovery codes. Confirm within five minutes. Enabling or disabling signs out other sessions. Each accepted code is consumed, so wait for a fresh code before signing in again. Password resets do not disable the authenticator. If the device is lost, import the personal setup key into a replacement authenticator. Losing both the device and this backup prevents sign-in. Use HTTPS on network deployments.
- **Account → Recovery code** requires your current password. Store the displayed single-use code offline and separate from your password. Generating a new code replaces the previous one. To recover access, choose **Forgot password?**, enter your workspace, username, saved code and a different password, then save the replacement code and sign in. The reset revokes all old sessions. Ordinary password changes, administrator password resets, changes to role or active status, and explicit disabling invalidate the saved code. Without a saved code, use administrator assistance. Email recovery and independent notifications remain unavailable. PostgreSQL upgrades require migration 0032 and refreshed runtime grants.
- **Account → Active sessions** lists the current account’s sessions, sign-in times, expiry and coarse browser/OS hints. Confirm remote sign-out to end another session. Browser identification is approximate, and several tabs can share a session. The server rejects further access by a revoked session. An offline device can only detect the change when it reconnects or its local deadline expires. Pending local work can be lost. PostgreSQL upgrades require migration 0031.
- In Catalog, expand **Tax rule (optional)** for a priced product to record a jurisdiction, source reference and version. Enter all three or clear all three. Update the version when changing the source or rate in the same jurisdiction. Source text is visible to order readers and in exports, so use a non-sensitive reference. No jurisdiction or rate is automatically determined or legally verified. After PostgreSQL migration 0030, reapply the runtime grants for the new product column.
- **Model evaluation** uses a disposable database and the local llama.cpp runtime. See [CPU measurements, raw traces and commands](BENCHMARKS.md).
- **Squirrel Brain** can answer “Shipment values today” or “Versandwerte letzte 7 Tage Lager WH-MAIN” locally without a model. Ask just “Shipment values” to choose a UTC period by number. Alternatively supply two ISO or dotted German dates, for example “Versandwerte vom 01.03.2025 bis 31.03.2025”. Only one warehouse code is supported per request. With no code, the report covers all visible warehouses. The web client excludes these local exchanges from subsequent model context.
- **Reports → Stock valuation** estimates current or historical UTC closing stock using the last local purchase receipt cost per product at the selected time. [Method, local Brain queries and limitations](docs/stock-valuation.md).
- **Reports → Shipment values → Accounting export** downloads a [draft journal](docs/shipment-journal.md) with separate dispatch and return postings for review.
- **Reports → Shipment values** shows changes in shipped value for an inclusive UTC date range (up to 366 days) and the warehouses the account may view. The report uses shipped package allocations and received customer returns, including returns awaiting inspection. It compares each affected line’s rounded balances before and after the period. A return for a previous shipment can produce a negative change. Missing prices or rates suppress the affected currency total. The CSV includes those lines as unpriced and leaves amounts blank. Limit of 10,000 affected lines per query. Narrow the date range or warehouse filter for larger datasets. This operational estimate excludes legacy shipments without package history and does not book revenue, refunds or tax.
- In Orders, expand **Order and shipment values** for a non-cancelled order. Compare requested quantities with cumulative shipped quantities by tax rate. Once returns arrive, two more views show received returns and the remaining shipped value. Download each estimate as a line-level CSV. EUR amounts are integer cents and tax rates are basis points (1900 means 19%). Each line uses the price and rate saved at order creation. Ordered and shipped totals stay unchanged. Returns count from physical receipt, including pending inspection. Return value equals rounded shipped value minus rounded remaining value for each line, including tax. The amounts do not represent approved credits or refunds. Missing terms suppress the affected estimate. The export is a point-in-time preview, not an invoice or accounting entry.
- Procurement is an early local slice with suppliers, purchase orders, discrepancy reporting/resolution and informational ASN records. ASN notices retain line and optional package-tree snapshots but do not book stock; physical receipt uses the normal scanned PO flow. Basic product supplier offers and user-confirmed purchase orders are implemented. Rich supplier contacts/addresses, price lists, currency conversion, supplier communication and scheduled automatic PO creation remain open. Open and partially received purchase orders can be edited with version checks or cancelled, with received quantities retained and protected. Putaway suggestions consider configured cm³ capacity, but not hierarchy, dimensions, handling compatibility or congestion. Basic QC supports accept/hold/reject splits and hold release; rejected stock can be partially or fully disposed from quarantine with an audited reason, while supplier return and settlement remain open. Workflow approvals exist as a generic local workflow step, not as approval flows wired into those WMS modules.
- The module runtime and Studio are early local slices: admins can enable or disable local declarative packages per tenant, but there is no package installer, signature verification, module migration, per-tenant capability grant, third-party executable plugin, connector, drag-and-drop editor, audience assignment, undo/redo or theme configuration. Changed module versions fail closed until configuration migration support exists. Only the shared overview page is configurable; other dashboards remain fixed React pages.
- PostgreSQL API and worker startup have passed a disposable local process test. Production backup and restore remain open. Local SQLite maintenance commands only cover the demo.
- Workflow definitions and approvals are managed through an admin editor/API. The editor supports the current data-only trigger and step types and previews a sample event without writes. The admin job queue provides outbox and scheduled-job dead-letter review/replay; approval expiry, fixed-interval ticks and IANA-time-zone cron ticks run through a durable local queue. External or inventory mutation actions, release-grade concurrency evidence remain open.
- The PWA has an app-shell cache and offline inventory view with local cycle-count, assigned-pick, putaway and PO-receipt queues. The server rechecks stock commands at sync; Chrome offline count replay has been exercised. Chrome tests also cover multi-tab expiry and permission changes. Cross-browser camera decoding and physical shared-device checks remain open.
- No model is bundled. Brain handles compact commands such as Seriennummer SN-1 and Lot L-01 SKU MOSS-001 locally. It asks for missing details and offers numbered SKU choices for reused serials. Free-form model requests require a configured provider. The native Ollama, Anthropic and OpenAI-compatible adapters support permission-filtered help, aggregate/per-product inventory and product lookup by SKU/name/barcode, warehouse-scoped lot/serial trace and aggregate movement reports, plus limited dashboard/workflow/internal-barcode/product-create/product-update proposals. The product requirement is that AI can operate every supported feature the signed-in user is permitted to use, through typed tools and the same server-side rules as the UI. Most app features do not yet have AI tools; broader provider setup, orchestration and held-out evaluation remain open. See [measured local results](BENCHMARKS.md).
- No SAP/Odoo/ERPNext/carrier/accounting connector is implemented or tested against a real system.
- Sales totals, tax previews and draft journals are estimates. Statutory accounting and compliance remain unverified.
- Squirrel uses the [MIT License](LICENSE). Dependencies and optional AI models carry their own terms. See the [dependency inventory](docs/dependency-license-inventory.md).

</details>

## Project documents

- [Research](RESEARCH.md) · [Feature matrix](FEATURE_MATRIX.md) · [Requirements](REQUIREMENTS.md)
- [Architecture](ARCHITECTURE.md) · [Data model](DATA_MODEL.md) · [Module SDK](MODULE_SPEC.md)
- [AI harness](AI_HARNESS_SPEC.md) · [Connector SDK](CONNECTOR_SPEC.md)
- [Brain setup and current limits](docs/brain.md) · [Bilingual user guide](docs/user-guide.md)
- [Workflow contract](WORKFLOW_SPEC.md)
- [Security](SECURITY.md) · [Threat model](THREAT_MODEL.md) · [Test plan](TEST_PLAN.md)
- [Implementation plan](IMPLEMENTATION_PLAN.md) · [Feature ideas](FeatureIdeas.md) · [Benchmarks](BENCHMARKS.md) · [Progress](PROGRESS.md)
- [1.0 additions](docs/release-1.0.md) · [API guide](docs/api.md) · [OpenAPI](docs/openapi.json) · [PostgreSQL migration foundation](docs/postgres-migrations.md) · [Roadmap](ROADMAP.md) · [Change log](CHANGELOG.md)

For contribution guidelines, see [Contributing](CONTRIBUTING.md). Please use synthetic data in issues, screenshots and recordings.
