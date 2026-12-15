# Squirrel for Python

Read warehouse data or post receipts against the [Squirrel v1 JSON API](../../docs/api.md). The synchronous client runs on Python 3.10+ and uses only the standard library at runtime. It does not need a model.

## Start here · Schnellstart

For versioned tools see [agent discovery and review](../../docs/agent-tools.md). The Python helpers are `agent_tools()`, `invoke_tool()` and `agent_reviews()`.

From the repository root, install in a virtual environment and try the read-only stock lookup. The server must already be running. Use an account with stock access and replace the example SKU as needed.

```sh
python -m pip install ./clients/python
python -m squirrel_wms --user alex --sku MOSS-001
```

Ohne Installation kannst du in `clients/python` direkt `python -m squirrel_wms --user alex` starten. Der Befehl fragt Passwort und gegebenenfalls den Einmalcode im Terminal ab. Er gibt pro sichtbarem Lagerplatz eine JSON-Zeile mit Bestand, Reservierung und verfügbarer Menge aus. Mit `--tenant` wählst du den Mandanten und mit `--origin` die Serveradresse. Für den lokalen Test ist `http://127.0.0.1:3001` voreingestellt. Außerhalb des eigenen Rechners ist HTTPS erforderlich.

## Read stock

```python
from decimal import Decimal
from getpass import getpass
from squirrel_wms import Client, SquirrelError

try:
    with Client("http://127.0.0.1:3001") as api:
        api.login("alex", getpass(), tenant_id="demo-leafypaw")
        rows = [r for r in api.inventory() if r["sku"] == "MOSS-001"]
        print(sum((Decimal(r["available"]) for r in rows), Decimal(0)))
        print(api.me()["expiresAt"])
except SquirrelError as error:
    print(error.status, error.code)
```

Use one client per user and thread. The context manager signs out at exit. Session cookies and CSRF tokens stay in memory. An expired or revoked session requires a fresh login. If the account uses an authenticator, supply `otp` as a six-character string to `login`. Complete enrollment in the web interface first. Never put passwords in arguments or source files. For unattended scripts read secrets from the deployment's secret store.

## Post a receipt · Wareneingang

This function **changes stock**. Call it with a signed-in client and an account permitted to receive goods at the target warehouse. Use a disposable demo tenant for experiments. Pass a real location scan and the barcode or serial numbers required by the product. Quantities are decimal strings.

```python
def receive_lot(api, operation_id, sku, quantity, location_id, scan, lot, expiry):
    receipt = api.receive({
        "sku": sku,
        "quantity": quantity,
        "locationId": location_id,
        "locationScanCode": scan,
        "lotCode": lot,
        "expiryDate": expiry,
    }, idempotency_key=operation_id)
    return receipt["qualityInspectionId"]
```

Create and persist a unique operation ID before submitting. If the connection drops, verify the outcome and retry that exact receipt with the same key. Changed payloads with the same key produce `IDEMPOTENCY_KEY_REUSED`. A successful receipt still awaits quality inspection.

Ein Wareneingang verändert den Bestand. Die Vorgangs-ID vor der Buchung speichern. Bei unklarer Antwort zuerst den Status prüfen. Für eine Wiederholung dieselben Daten und dieselbe ID verwenden. Eine neue ID kann eine zweite Buchung auslösen. Bei `LOCATION_SCAN_REQUIRED` muss der Zielplatz gescannt werden. Bei HTTP 403 fehlen Berechtigungen.

## Record a count · Inventurzählung

Capture the server, tenant, account and workspace generation while online, before collecting a count. Keep the scope with the inventory snapshot. The following example accepts a signed-in client and an inventory row with exactly one lot. Check the physical location and quantity before submitting. Serial-tracked products also require the scanned serial numbers.

```python
from dataclasses import asdict
from uuid import uuid4
from squirrel_wms import OfflineScope

def prepare_count(scope, row, scanned_location, quantity):
    if row["locationCode"] != scanned_location:
        raise ValueError("Check the location")
    lot, = row["lots"]
    return {
        "scope": asdict(scope),
        "key": str(uuid4()),
        "body": {
            "sku": row["sku"], "locationId": row["locationId"],
            "locationScanCode": scanned_location, "lotId": lot["id"],
            "expectedBalanceVersion": lot["version"],
            "countedQuantity": quantity, "reason": "Physical count",
        },
    }

def submit_count(api, saved):
    return api.count(saved["body"], scope=OfflineScope(**saved["scope"]),
                     idempotency_key=saved["key"])
```

Call `scope = api.offline_scope()` before `rows = api.inventory()`. Supply the original scope, selected row, actual scan and decimal quantity string to `prepare_count`. Store the returned record securely before submission. The client does not persist a queue. On a retry reuse the entire record. A scoped POST checks `auth/me` and sends the original `X-Squirrel-Generation` header. Pass `scope=` to `api.request("POST", ...)` for picks, purchase order receipts, putaway and reviewed connector replay. Omission on the generic method retains generation zero semantics.

On `OFFLINE_IDENTITY_CHANGED`, reconnect to the original server, tenant and account. On `OFFLINE_GENERATION_CHANGED`, stop synchronization and reconcile the physical stock. Never attach a new scope to old work. Both local errors have `status=None`. A stale generation detected by the server returns HTTP 409.

Rufe vor der Bestandsabfrage `scope = api.offline_scope()` auf. Speichere das Ergebnis von `prepare_count` geschützt ab und verwende bei Wiederholungen denselben Datensatz. Bei `OFFLINE_IDENTITY_CHANGED` stimmen Server, Arbeitsbereich oder Konto nicht überein. Melde dich mit der ursprünglichen Identität an. Bei `OFFLINE_GENERATION_CHANGED` den Abgleich stoppen und den Bestand neu prüfen. Übertrage alte Aufträge niemals mit einer neuen Kennzahl.

## Other operations and errors

- `api.products()`, `api.orders()` and `api.inventory()` return lists of dictionaries scoped by server permissions.
- `api.request("GET", "reports/recall-trace", params={"sku": "MOSS-001", "lotCode": "DEMO"})` illustrates a relative route. Use `body` for JSON writes and `idempotency_key` where required. See the [API contract](../../docs/openapi.json). Use the dedicated session methods for authentication.
- `SquirrelError.status` is the HTTP status when available. `code` distinguishes server errors, missing sessions, transport failures, unexpected redirects and invalid responses. A 401 clears the session. For 429 wait before a new attempt. The client never retries automatically. A transport error during a write leaves the outcome uncertain.
- Requests use a 15-second socket timeout by default. Set `Client(origin, timeout=30)` for slower installations. Responses are limited to 16 MiB. Binary downloads, streaming and file uploads are outside this JSON client.

## Verify

From the repository root with Node dependencies installed, run `node --import tsx --test tests/python-client.test.mjs`. The test starts an isolated API on loopback with temporary SQLite data and runs the Python suite over HTTP, including a full restore and repeated count submission. The PostgreSQL integration suite checks two simultaneous tenant sessions and a count with a nonzero generation. Override the Python executable using `SQUIRREL_TEST_PYTHON` if needed.
