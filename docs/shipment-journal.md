# Shipment journal draft

Open **Reports → Shipment values**, apply an inclusive UTC date range and optional warehouse, then expand **Accounting export**. Download the JSON draft for review. The same filters work on the API.

    GET /api/v1/reports/sales/journal?from=2026-12-01&to=2026-12-12&warehouseId=warehouse-main

The account needs `orders.read`. With no warehouse filter, only warehouses visible to the caller contribute. An inaccessible warehouse returns 403. The report covers up to 366 days and 10,000 affected order lines. A missing unit price or tax rate on any affected line stops the entire draft with HTTP 409 and `JOURNAL_INCOMPLETE`. Use the separate sales CSV to locate incomplete lines.

## Import contract

- Accept schema `squirrel.shipment-journal.v1` and status `draft`. Check the tenant ID, inclusive UTC dates, warehouse codes and expected currencies. Each download reads the current data. Previously exported periods are neither locked nor marked as posted.
- Each entry represents one direction of activity for one order line across the period. It carries the order number, stable line ID, SKU, unit, quantity, period opening and closing quantities, warehouse, currency, unit price, tax rate in basis points and optional rule snapshot. Quantities are decimal strings. Monetary amounts are integer strings in the currency's minor unit.
- Review `missingTaxProfiles` and the jurisdiction, source and version of each rule. A zero rate is valid input. A missing profile does not establish an exemption.
- Map `receivable`, `sales` and `output_tax` to the destination accounts before import. A dispatch debits the gross amount to receivables and credits sales and tax. A received return reverses those sides even if inspection is pending. Zero amounts omit the corresponding posting. A zero-value movement retains its entry with an empty postings array.
- Reconcile debits and credits per entry and signed changes against `totals` per currency. Treat a repeated download as a replacement. Reject overlapping imports or reconcile them manually, including exports with different warehouse selections. No connector sends or commits these drafts.

## Rounding and timing

For each line, calculate net and tax at opening quantity, opening plus all dispatches, and closing quantity after returns. Round net half up to the nearest minor unit, then calculate and round tax on that net using the stored rate. The two successive differences preserve the period change. This grouping does not reconstruct the order of individual events within the period.

For example, shipping 0.25 units at EUR 19.99 net with a 19% rate yields 500 net and 95 tax in cents. Receiving 0.10 units back reverses 200 net and 38 tax. The remaining gross value is 357 cents.

These are operational estimates. The export does not issue invoices, approve credits, decide recognition dates, determine tax applicability or certify compliance with any jurisdiction or accounting product.
