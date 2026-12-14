# Current and historical stock valuation

Open **Reports → Stock valuation** as an administrator or warehouse manager. Choose one warehouse or keep all visible warehouses. Leave the date empty for current stock or choose a completed UTC day. Run the report to apply the filters. The JSON download contains all pages of the displayed snapshot, the generation time and `asOfUtc` (null for current stock).

## Closing balances

The local assistant accepts both ISO dates and German day-month-year dates with dots. For example, ask “Wie hoch war der Lagerwert im Lager WH-MAIN am 31.12.2025?”. The API query parameter still uses ISO dates.

For “Lagerwert Lager WH-NORTH oder Lager WH-MAIN am 31.12.2025”, Brain lists the two supplied codes in order. Reply “2” to select WH-MAIN. The list only repeats input and does not indicate which codes exist. Brain checks current access before querying. If the date is invalid or ambiguous, reply with one completed date. An unrelated answer breaks the clarification sequence. Repeat the full question if the original request has fallen outside the last eight messages.

For example, `GET /api/v1/reports/valuation?warehouseId=warehouse-main&asOf=2025-12-31` includes movements before 2026-01-01 00:00 UTC. In Brain ask “Lagerwert Lager WH-MAIN am 2025-12-31” or “Stock value warehouse WH-MAIN as of 2025-12-31”. Use the UTC date even if the warehouse uses another time zone.

The historical query adds destinations and subtracts sources at each visible location. Transfers inside a warehouse cancel out. Cross-warehouse transfers affect only the visible side when the caller can see just one warehouse. The price reference requires both the receipt and its linked stock movement to precede the cutoff. The report uses stored event timestamps, not transaction commit times.

Each location's full movement history must also reconcile with its current on-hand balance. A difference or a negative closing balance returns HTTP 409 with `VALUATION_HISTORY_INCOMPLETE`. Check the movement ledger and projections before relying on the report. An empty day before the first recorded opening balance shows no positions. This check cannot prove the completeness of records predating Squirrel.

Warehouse access, location assignments and catalog labels are evaluated at query time. This is a reconstruction from the available ledger. It cannot reproduce a previously issued statement if historical records are later imported or metadata changes. Retain the downloaded snapshot when an exact prior view is required.

The local assistant accepts “Stock value warehouse WH-MAIN” and “Wie hoch ist der Lagerwert im Lager WH-MAIN?”. Omit the warehouse filter to include all visible warehouses. These questions work without a configured model. The answer contains currency subtotals and coverage counts. The web client excludes the exchange from subsequent model context.

## Scope and calculation

`GET /api/v1/reports/valuation?warehouseId=warehouse-main` requires `procurement.manage` and warehouse view access. A single database statement reads on-hand quantities and purchase costs within the tenant. The optional warehouse ID narrows the allowed scope. More than 10,000 warehouse/product pairs cause an error instead of a truncated estimate.

The method `last_po_receipt_per_warehouse_v1` uses the latest purchase order receipt by time for each product in its current warehouse. Ties use descending receipt ID. Cost and currency come from the received order line. Later offer changes do not reprice that line.

1. Add positive on-hand balances across locations for the warehouse and product. Reserved and uninspected goods are included. Open purchase orders add no quantity.
2. Multiply the quantity in thousandths by the unit cost in minor currency units. Round half up once per warehouse and product. For example, 1.5 units at EUR 2.25 produce EUR 3.38.
3. Add rounded values separately per currency. The JSON contains exact decimal quantity strings and integer money strings. A zero cost contributes zero.
4. Check `missing` before using any subtotal. A missing purchase receipt (`no_receipt`), changed unit (`unit_changed`) or missing cost or currency (`no_cost`) leaves the value null. No older receipt, other warehouse, current supplier offer or sale price replaces a missing cost.

The estimate applies the same local reference cost to all stock of that product, including transfers, direct receipts and returns. Its source is a price reference, not proof of purchase for a specific lot. The report does not follow acquisition costs across transfers, allocate freight, convert currencies or post accounting entries. No jurisdictional or accounting certification is claimed.
