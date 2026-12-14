import { DomainError, formatQuantity, lineNetMinor, parseQuantity, taxMinor } from '@squirrel/domain';
import type { InventoryReadRow } from './inventory-read-repository.ts';
import { readTaxProfile } from './tax-profile.ts';

// A single statement reads the opening balance and period changes from the same snapshot.
export function salesSql(pg: boolean) {
  const schema = pg ? 'public.' : '';
  const tenant = pg ? '$1' : ':tenant';
  const visible = pg ? '= ANY($2::text[])' : 'IN (SELECT value FROM json_each(:sites))';
  const start = pg ? '$3::timestamptz' : ':start';
  const end = pg ? '$4::timestamptz' : ':end';
  return `WITH events AS (
    SELECT a.tenant_id, b.order_id, a.order_line_id, b.shipped_at AS event_time,
      a.quantity_milli AS sent, 0 AS received
    FROM ${schema}order_packages b JOIN ${schema}order_package_allocations a
      ON a.tenant_id=b.tenant_id AND a.package_id=b.id
    WHERE b.tenant_id=${tenant} AND b.status='shipped' AND b.shipped_at < ${end}
    UNION ALL
    SELECT tenant_id, order_id, order_line_id, received_at, 0, quantity_milli
    FROM ${schema}customer_return_receipts WHERE tenant_id=${tenant} AND received_at < ${end}
  ), balances AS (
    SELECT e.tenant_id, e.order_id, e.order_line_id,
      SUM(CASE WHEN event_time < ${start} THEN sent-received ELSE 0 END) AS opening,
      SUM(CASE WHEN event_time >= ${start} THEN sent ELSE 0 END) AS shipped,
      SUM(CASE WHEN event_time >= ${start} THEN received ELSE 0 END) AS returned
    FROM events e JOIN ${schema}orders o ON o.tenant_id=e.tenant_id AND o.id=e.order_id
    WHERE o.warehouse_id ${visible}
    GROUP BY e.tenant_id, e.order_id, e.order_line_id
    HAVING MAX(event_time) >= ${start}
  )
  SELECT b.*, o.order_number, o.currency_code, w.code AS warehouse_code, p.sku, p.uom,
    l.unit_price_minor, l.tax_rate_bps, l.tax_profile
  FROM balances b JOIN ${schema}orders o ON o.tenant_id=b.tenant_id AND o.id=b.order_id
  JOIN ${schema}warehouses w ON w.tenant_id=o.tenant_id AND w.id=o.warehouse_id
  JOIN ${schema}order_lines l ON l.tenant_id=b.tenant_id AND l.id=b.order_line_id AND l.order_id=o.id
  JOIN ${schema}products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
  ORDER BY w.code, o.order_number, p.sku, l.id LIMIT 10001`;
}

export function salesReport(rows: InventoryReadRow[], from: string, to: string) {
  if (rows.length > 10000) throw new DomainError('SALES_REPORT_TOO_LARGE', 'Select a shorter period or a single warehouse.', 400);
  const totals = new Map<string, { currency: string; missing: number; net: bigint; tax: bigint }>();
  const lines = rows.map(row => {
    const opening = Number(row.opening), shipped = Number(row.shipped), returned = Number(row.returned);
    const closing = opening + shipped - returned;
    if (![opening, shipped, returned, closing].every(n => Number.isSafeInteger(n) && n >= 0))
      throw new DomainError('SALES_HISTORY_INCOMPLETE', 'Check the package and return history for this period.', 409);
    const currency = String(row.currency_code);
    const sum = totals.get(currency) ?? { currency, missing: 0, net: 0n, tax: 0n };
    const price = row.unit_price_minor == null ? null : Number(row.unit_price_minor);
    const rate = row.tax_rate_bps == null ? null : Number(row.tax_rate_bps);
    let amounts = null;
    if (price !== null && rate !== null) {
      const before = lineNetMinor(price, opening), after = lineNetMinor(price, closing);
      const net = after - before;
      const tax = taxMinor(after, rate) - taxMinor(before, rate);
      amounts = { before, after, beforeTax: taxMinor(before,rate), afterTax: taxMinor(after,rate), net, tax, gross: net + tax };
      sum.net += BigInt(net);
      sum.tax += BigInt(tax);
    } else sum.missing++;
    totals.set(currency, sum);
    return {
      warehouse: String(row.warehouse_code), order: String(row.order_number), line: String(row.order_line_id),
      sku: String(row.sku), unit: String(row.uom), currency, price, rate, rule: readTaxProfile(row.tax_profile),
      opening: formatQuantity(opening), shipped: formatQuantity(shipped), returned: formatQuantity(returned),
      closing: formatQuantity(closing), amounts,
    };
  });
  return { from, to, lines, totals: [...totals.values()].map(({currency, missing, net, tax}) => ({
    currency, missing, amounts: missing ? null : { net: String(net), tax: String(tax), gross: String(net + tax) },
  })) };
}

export function journalDraft(report: ReturnType<typeof salesReport>, tenantId: string) {
  const entries = report.lines.flatMap(line => {
    const { amounts, price, rate, shipped, returned, ...source } = line;
    if (!amounts || price === null || rate === null)
      throw new DomainError('JOURNAL_INCOMPLETE', 'Every line needs a price and tax rate.', 409);
    // Apply dispatches first, then reverse returns from the same rounded intermediate balance.
    const peak = parseQuantity(line.opening, { allowZero: true }) + parseQuantity(shipped, { allowZero: true });
    const peakNet = lineNetMinor(price, peak), peakTax = taxMinor(peakNet, rate);
    return (['dispatch', 'return'] as const).flatMap(kind => {
      const reverse = kind === 'return';
      const quantity = reverse ? returned : shipped;
      if (quantity === '0') return [];
      const net = peakNet - (reverse ? amounts.after : amounts.before);
      const tax = peakTax - (reverse ? amounts.afterTax : amounts.beforeTax);
      const posting = (accountRole: string, debit: boolean, minor: number) => ({
        accountRole, side: debit !== reverse ? 'debit' : 'credit', minor: String(minor),
      });
      return [{
        ...source, kind, quantity, unitNetMinor: String(price), taxRateBps: rate,
        postings: [posting('receivable', true, net + tax), posting('sales', false, net),
          posting('output_tax', false, tax)].filter(p => p.minor !== '0'),
      }];
    });
  });
  return {
    schema: 'squirrel.shipment-journal.v1', status: 'draft', tenantId,
    fromUtc: report.from, toUtc: report.to, rounding: 'line_half_up_v1',
    missingTaxProfiles: report.lines.filter(l => !l.rule).length, entries, totals: report.totals,
  };
}

export function salesCsv(report: ReturnType<typeof salesReport>) {
  const cell = (value: string | number | null | undefined) => {
    const text = String(value ?? '');
    const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/u.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const header = 'from_utc,to_utc,warehouse,order,line,sku,unit,opening,shipped,returned,closing,currency,unit_net_minor,tax_rate_bps,jurisdiction,rule_source,rule_version,rounding,opening_net_minor,opening_tax_minor,closing_net_minor,closing_tax_minor,status,net_change_minor,tax_change_minor,gross_change_minor';
  const rows = report.lines.map(r => [report.from, report.to, r.warehouse, r.order, r.line, r.sku, r.unit,
    r.opening, r.shipped, r.returned, r.closing, r.currency, r.price, r.rate, r.rule?.jurisdiction,
    r.rule?.source, r.rule?.version, 'line_half_up_v1', r.amounts?.before, r.amounts?.beforeTax,
    r.amounts?.after, r.amounts?.afterTax, r.amounts ? 'estimate' : 'unpriced',
    r.amounts?.net, r.amounts?.tax, r.amounts?.gross].map(cell).join(','));
  return [header, ...rows, ''].join('\r\n');
}
