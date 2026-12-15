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

## Other operations and errors

- `api.products()`, `api.orders()` and `api.inventory()` return lists of dictionaries scoped by server permissions.
- `api.request("GET", "reports/recall-trace", params={"sku": "MOSS-001", "lotCode": "DEMO"})` illustrates a relative route. Use `body` for JSON writes and `idempotency_key` where required. See the [API contract](../../docs/openapi.json). Use the dedicated session methods for authentication.
- `SquirrelError.status` is the HTTP status when available. `code` distinguishes server errors, missing sessions, transport failures, unexpected redirects and invalid responses. A 401 clears the session. For 429 wait before a new attempt. The client never retries automatically. A transport error during a write leaves the outcome uncertain.
- Requests use a 15-second socket timeout by default. Set `Client(origin, timeout=30)` for slower installations. Responses are limited to 16 MiB. Binary downloads, streaming and file uploads are outside this JSON client.

## Verify

From the repository root with Node dependencies installed, run `node --import tsx --test tests/python-client.test.mjs`. The test starts an isolated API on loopback with temporary SQLite data and runs the Python suite over HTTP. The PostgreSQL integration suite also checks two simultaneous tenant sessions. Override the Python executable using `SQUIRREL_TEST_PYTHON` if needed.
