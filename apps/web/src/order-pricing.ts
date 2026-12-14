import { formatQuantity, lineNetMinor, parseQuantity, taxMinor } from '@squirrel/domain';
import type { Order } from './api';

type Amounts = { netMinor: number; taxMinor: number; grossMinor: number };
const zero = (): Amounts => ({ netMinor: 0, taxMinor: 0, grossMinor: 0 });
function add(total: Amounts, line: Amounts) {
  total.netMinor += line.netMinor;
  total.taxMinor += line.taxMinor;
  total.grossMinor += line.grossMinor;
  if (!Number.isSafeInteger(total.grossMinor)) throw new RangeError('Order total exceeds safe precision');
}

function amountsFor(price: number, rate: number, milli: number): Amounts {
  const netMinor = lineNetMinor(price, milli);
  const tax = taxMinor(netMinor, rate);
  return { netMinor, taxMinor: tax, grossMinor: netMinor + tax };
}

export function hasReceivedReturns(order: Order) {
  return order.lines.some(line => line.returnLots.some(lot => Number(lot.returned) > 0));
}

// Round once per cumulative line, then sum the rounded taxes by rate.
export function orderPricing(order: Order, basis: 'requested' | 'shipped' | 'returned' | 'retained') {
  if (order.status === 'cancelled') return null;
  const groups = new Map<number, Amounts>();
  const total = zero();
  const lines = [];
  for (const line of order.lines) {
    const adjusted = basis === 'returned' || basis === 'retained';
    const original = parseQuantity(basis === 'requested' ? line.requested : line.shipped, { allowZero: true });
    if (!original) continue;
    let returned = 0;
    if (adjusted) {
      let shipped = 0;
      for (const lot of line.returnLots) {
        const sent = parseQuantity(lot.shipped, { allowZero: true });
        const received = parseQuantity(lot.returned, { allowZero: true });
        if (received > sent) return null;
        returned += received;
        shipped += sent;
      }
      if (shipped !== original) return null;
      if (basis === 'returned' && !returned) continue;
    }
    const { taxRateBps, unitPriceMinor, sku, uom } = line;
    if (taxRateBps == null || unitPriceMinor == null) return null;
    const remaining = amountsFor(unitPriceMinor, taxRateBps, original - returned);
    const quantity = formatQuantity(basis === 'returned' ? returned : original - returned);
    let amounts = remaining;
    if (basis === 'returned') {
      // Subtract rounded balances so a fractional return cannot create or lose a cent.
      const sent = amountsFor(unitPriceMinor, taxRateBps, original);
      amounts = { netMinor: sent.netMinor - remaining.netMinor, taxMinor: sent.taxMinor - remaining.taxMinor,
        grossMinor: sent.grossMinor - remaining.grossMinor };
    }
    const group = groups.get(taxRateBps) ?? zero();
    add(group, amounts);
    groups.set(taxRateBps, group);
    add(total, amounts);
    lines.push({ sku, uom, quantity, unitPriceMinor, taxRateBps, profile: line.taxProfile, ...amounts });
  }
  if (!lines.length) return null;
  return { basis, orderNumber: order.orderNumber, currency: order.currencyCode, lines, total,
    groups: [...groups].sort(([a],[b]) => a - b).map(([rate, amounts]) => ({ rate, ...amounts })) };
}

export type PricingPreview = NonNullable<ReturnType<typeof orderPricing>>;

export function pricingCsv(preview: PricingPreview) {
  const cell = (value: string | number) => {
    const raw = String(value);
    const safe = /^[\s\u0000-\u001f]*[=+@\-]/u.test(raw) ? "'" + raw : raw;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const rows = preview.lines.map(line => [
    preview.basis === 'returned' || preview.basis === 'retained' ? 'estimate_after_receipt' : 'estimate_before_returns', preview.orderNumber, preview.basis, preview.currency,
    line.sku, line.quantity, line.uom, line.unitPriceMinor, line.taxRateBps,
    line.profile?.jurisdiction ?? '', line.profile?.source ?? '', line.profile?.version ?? '', 'line_half_up_v1',
    line.netMinor, line.taxMinor, line.grossMinor,
  ].map(cell).join(','));
  return ['document,order,basis,currency,sku,quantity,uom,unit_net_minor,tax_rate_bps,jurisdiction,rule_source,rule_version,rounding,net_minor,tax_minor,gross_minor', ...rows, ''].join('\r\n');
}
