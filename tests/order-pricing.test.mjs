import test from 'node:test';
import assert from 'node:assert/strict';
import { orderPricing, pricingCsv } from '../apps/web/src/order-pricing.ts';

const line = { sku: 'A', uom: 'each', requested: '1.5', shipped: '0.5', unitPriceMinor: 1999, taxRateBps: 1900 };
const order = { orderNumber: 'SO-12345678', status: 'partially_shipped', currencyCode: 'EUR', lines: [
  line, { ...line, sku: 'B', requested: '1', shipped: '0', unitPriceMinor: 300, taxRateBps: 700 },
] };

test('order and partial shipment values use separate quantities and sorted rate groups', () => {
  const full = orderPricing(order, 'requested');
  assert.deepEqual(full.groups, [
    { rate: 700, netMinor: 300, taxMinor: 21, grossMinor: 321 },
    { rate: 1900, netMinor: 2999, taxMinor: 570, grossMinor: 3569 },
  ]);
  assert.deepEqual(full.total, { netMinor: 3299, taxMinor: 591, grossMinor: 3890 });
  const partial = orderPricing(order, 'shipped');
  assert.deepEqual(partial.total, { netMinor: 1000, taxMinor: 190, grossMinor: 1190 });
  assert.equal(partial.lines.length, 1);
  assert.match(pricingCsv(partial), /"shipped","EUR","A","0.5","each","1999","1900","","","","line_half_up_v1","1000","190","1190"\r\n$/);
});

test('tax groups sum rounded line taxes and preserve a zero rate', () => {
  const small = { ...line, unitPriceMinor: 3, requested: '1' };
  const full = orderPricing({ ...order, lines: [small, small, { ...small, taxRateBps: 0 }] }, 'requested');
  assert.deepEqual(full.groups.map(g => [g.rate, g.taxMinor]), [[0, 0], [1900, 2]]);
  assert.equal(full.total.grossMinor, 11);
});

test('missing terms block affected previews, cancellation and empty shipments have no export', () => {
  const incomplete = { ...order, lines: [line, { ...order.lines[1], unitPriceMinor: null }] };
  assert.equal(orderPricing(incomplete, 'requested'), null);
  assert.equal(orderPricing(incomplete, 'shipped').total.grossMinor, 1190);
  assert.equal(orderPricing({ ...order, lines: [{ ...line, taxRateBps: null }] }, 'shipped'), null);
  assert.equal(orderPricing({ ...order, lines: [order.lines[1]] }, 'shipped'), null);
  assert.equal(orderPricing({ ...order, status: 'cancelled' }, 'requested'), null);
});

test('CSV quotes fields and neutralizes spreadsheet formulas after whitespace', () => {
  const csv = pricingCsv(orderPricing({ ...order, lines: [{ ...line, sku: ' =1+1', uom: 'a,"b"' }] }, 'requested'));
  assert.ok(csv.includes('"\' =1+1","1.5","a,""b"""'));
});

test('fractional returns across lots reconcile every cent of the shipped line', () => {
  const part = { ...line, shipped: '1', unitPriceMinor: 5, returnLots: [
    { shipped: '0.6', returned: '0.2' }, { shipped: '0.4', returned: '0.3' },
  ] };
  const sale = { ...order, lines: [part] };
  const retained = orderPricing(sale, 'retained');
  const received = orderPricing(sale, 'returned');
  assert.deepEqual(orderPricing(sale,'shipped').total, { netMinor: 5, taxMinor: 1, grossMinor: 6 });
  assert.deepEqual(retained.total, { netMinor: 3, taxMinor: 1, grossMinor: 4 });
  assert.deepEqual(received.total, { netMinor: 2, taxMinor: 0, grossMinor: 2 });
  assert.equal(received.lines[0].quantity, '0.5');
  assert.ok(pricingCsv(received).includes('"returned","EUR","A","0.5","each","5","1900","","","","line_half_up_v1","2","0","2"'));
});

test('full returns show zero retained value and preserve unaffected lines', () => {
  const full = { ...line, returnLots: [{ shipped: '0.5', returned: '0.5' }] };
  const other = { ...line, sku: 'B', taxRateBps: 0, returnLots: [{ shipped: '0.5', returned: '0' }] };
  const sale = { ...order, lines: [full, other] };
  assert.equal(orderPricing(sale,'returned').lines.length,1);
  assert.equal(orderPricing(sale,'retained').total.grossMinor,1000);
  assert.equal(orderPricing({ ...order, lines: [full] },'retained').total.grossMinor,0);
  assert.equal(orderPricing({ ...order, lines: [other] },'returned'),null);
});

test('invalid lot coverage cannot produce adjusted estimates', () => {
  for (const returnLots of [[], [{ shipped: '0.5', returned: '0.6' }], [{ shipped: '0.4', returned: '0.1' }]]) {
    const sale = { ...order, lines: [{ ...line, returnLots }] };
    assert.equal(orderPricing(sale,'returned'),null);
    assert.equal(orderPricing(sale,'retained'),null);
  }
});
