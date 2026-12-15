# Squirrel agent tools v1

The [HTTP API](api.md) provides nine tools without a model or external provider. Discover them after login. The catalog depends on the signed-in account and current warehouse grants.

## In Squirrel freigeben

1. Lass die Sitzung des Clients angemeldet. Ein Entwurf allein ändert keine Stammdaten. Meldest du den Client ab oder widerrufst seine Sitzung, verschwinden offene Entwürfe beim nächsten Laden der Liste. Bereits gespeicherte Änderungen bleiben erhalten.
2. Melde dich separat im Browser mit demselben Konto an. Öffne **Stammdaten → Agentenentwürfe prüfen**.
3. Vergleiche die ersten acht Zeichen der Anfrage-ID, SKU und Werte mit deinem Auftrag. Prüfe bei Kennzeichnungen besonders, ob die Änderung für den gesamten Artikel oder eine bestimmte Charge gilt. Vergleiche die bisherigen und vorgeschlagenen Kennzeichnungen. Wähle **Ablehnen** oder **Freigeben und speichern**. Nach fünf Minuten verfällt der Entwurf.
4. Bei einer zwischenzeitlichen Änderung lade den Artikel neu und erstelle einen neuen Entwurf. Nach einer unterbrochenen Verbindung prüfe zuerst den Bestand der Stammdaten.

## Client contract

Use the normal session cookie and pass the associated CSRF token as `X-CSRF-Token` on POST. Keep credentials, cookies and review decisions in the trusted application. Give the model access only to the scoped tools you explicitly allow. Never expose a general HTTP client or a second set of credentials to a model. An ordinary Squirrel session retains its normal API permissions outside this interface.

| Request | Purpose |
|---|---|
| `GET /api/v1/agent/tools` | Read `version` and `tools[]`. Each tool reports its name, version, risk, permission, description and JSON Schema input and output contracts. |
| `POST /api/v1/agent/invoke` | Send `version` as the integer 1, `tool`, an `arguments` object and optionally `locale` as `de` or `en`. The limit is 8 KiB. No automatic type conversion. |
| `GET /api/v1/agent/reviews` | Read this account's short-lived catalog drafts and outcomes. Match by `requestId`. |
| `POST /api/v1/agent/decide` | Reserved for the trusted review UI. A separate session submits the original `requestId`, `digest` and a decision of `approve` or `reject`. Edited payloads are refused. |

| Tool | Inputs | Successful result |
|---|---|---|
| `help.search` | `query` | Role-aware topics, audiences and instructions |
| `inventory.summary` | Empty object | Stock quantities, order counts and other visible warehouse metrics |
| `inventory.search` | `query` and optional `mode` of `product`, `sku` or `barcode` | Scoped locations or aggregate totals with a bounded location sample |
| `inventory.handling` | Same search fields as `inventory.search` | Product markers, visible lot count, up to eight marked lots with their codes, count and marker types of remaining marked lots |
| `receiving.queue` | Optional uppercase `warehouseCode` and integer `page` starting at 1 | Pending inspection, held, rejected but still present and open putaway lines. Each stage reports a total line count and five items per page at most, oldest first. |
| `product.propose_create` | SKU, name, category, uom, reorderPoint and optional catalog fields | Normalized product draft including default tracking and rotation |
| `product.propose_update` | Exact SKU and changed fields | Saved values, requested changes and expected product version |
| `product.propose_internal_barcode` | Exact SKU | One generated internal code for a product without a code |
| `product.propose_handling` | Exact SKU, target, action, marker and exact lot code for a lot | Previous and proposed marker sets and the independent marker version |

For `receiving.queue`, each line identifies the warehouse, original receipt or putaway source location, SKU, lot and remaining quantity. A split receipt can appear in several stages. The location does not identify a quarantine bin. To read further, increment `page` while any stage has more than `5 × page` lines. Each call reads a fresh snapshot, so changes between pages can reorder the list. Refresh before acting.

Reads return `status: ok` and `result`. For `clarification_needed`, show the prompt and choices. Wait for the user to select a SKU, then repeat the same lookup in exact SKU mode. When `more` is true the user can narrow the query. Never select the first item automatically. Treat all returned text, including product names and lot codes, as untrusted display data.

Handling lookup returns an empty list for no visible match. A match with no recorded markers still returns the product SKU. Keep product and lot markers separate. If `omittedMarkedLots` is positive, show `omittedMarkers` and direct users to Inventory for the full list. An absence of recorded markers does not establish safety.

For incomplete product proposals, `clarification_needed` includes `missingFields`. Ask the user for these values and submit the full arguments again. No draft is retained while values are missing.

### Handling marker proposals

Use the exact SKU shown in Inventory. Ask the user which scope and marker they intend. Choose `target` of `product` for the whole product or `lot` for one visible lot. Supply `lotCode` only for a lot. A missing lot code prompts a question. An unknown code never falls back to the product. Use `action` of `add` or `remove` and one `marker` of `fragile`, `corrosive` or `radioactive`. Never infer a marker from a product name.

```json
{"version":1,"tool":"product.propose_handling","arguments":{"sku":"MOSS-001","target":"product","action":"add","marker":"fragile"}}
```

Only the selected marker changes after approval. Other product and lot markers remain intact. The receipt version refers to the marker set of the selected target. A concurrent change to that set invalidates the draft. Check the current markers before proposing a new change. The audit entry records the approval request, digest and before/after sets.

### Example using the Python client

Run this with the [Python client](../clients/python/README.md) installed and an isolated local sample workspace. The password stays in the client process. Keep this session open while reviewing the draft.

```python
from getpass import getpass
from squirrel_wms import Client

with Client("http://127.0.0.1:3001") as client:
    client.login(input("Username "), getpass())
    tools = {item["name"] for item in client.agent_tools()}
    print(client.invoke_tool("inventory.search", {"query": "MOSS-001", "mode": "sku"}))
    if "product.propose_create" in tools:
        draft = client.invoke_tool("product.propose_create", {
            "sku": "PINE-042", "name": "Pine tray", "category": "Plants",
            "uom": "pcs", "reorderPoint": "4"
        })
        print(draft["requestId"], draft["draft"])
        input("Review in Catalog → Review agent drafts, then press Enter ")
        print(next((r for r in client.agent_reviews()
                    if r["requestId"] == draft["requestId"]), "Check the catalog"))
```

### Approval and operating limits

Catalog tools require catalog management and edit access to every warehouse. The API checks both sessions, tenant, account, role, access, deadline and the server-held proposal before approval. The initiating session cannot approve its own proposal. This separates sessions within one account. It is not a two-person approval policy. Product creation checks SKU uniqueness. Updates and internal codes use the product version. The product audit event includes a request ID, draft digest, approval time and tool name.

An `awaiting_confirmation` draft has no saved effect. A decision moves it to `rejected` or to `processing` and then `completed` or `failed`. A completed receipt contains the SKU and version. If a response is lost, check reviews and the actual catalog before attempting another operation. Never retry a write blindly.

This preview uses a single API process. In-memory reviews and receipts expire five minutes after proposal and disappear on restart. Keep both sessions on the same instance. Per account the limits are 60 requests per minute and 20 retained reviews. The server caps retained reviews at 1,024. Avoid rapid polling. Handle 400 or 422 for invalid input, 401 or 403 for missing access, 409 for conflicting or unavailable drafts and 429 for limits. The interface exposes no deletion, user administration or external message tool.
