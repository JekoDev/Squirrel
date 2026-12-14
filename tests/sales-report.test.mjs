import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { journalDraft, salesSql, salesReport, salesCsv } from '../apps/api/src/sales-report.ts';

test('sales report carries previous shipments over UTC boundaries and isolates warehouse and tenant', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE orders(tenant_id,id,warehouse_id,order_number,currency_code);
      CREATE TABLE order_lines(tenant_id,id,order_id,product_id,unit_price_minor,tax_rate_bps,tax_profile);
      CREATE TABLE products(tenant_id,id,sku,uom);
      CREATE TABLE warehouses(tenant_id,id,code);
      CREATE TABLE order_packages(tenant_id,id,order_id,shipped_at,status);
      CREATE TABLE order_package_allocations(tenant_id,package_id,order_line_id,quantity_milli);
      CREATE TABLE customer_return_receipts(tenant_id,order_id,order_line_id,received_at,quantity_milli);
      INSERT INTO warehouses VALUES ('a','w','W'),('b','w','hidden');
      INSERT INTO orders VALUES ('a','o','w','SO-1','EUR'),('b','o','w','hidden','USD');
      INSERT INTO order_lines VALUES ('a','l','o','p',5,1900,NULL);
      INSERT INTO products VALUES ('a','p','=1+1','pcs');
      INSERT INTO order_packages VALUES ('a','box','o','2026-11-30T23:59:59.999Z','shipped');
      INSERT INTO order_package_allocations VALUES ('a','box','l',1000);
      INSERT INTO customer_return_receipts VALUES ('a','o','l','2026-12-01T00:00:00.000Z',500),
        ('a','o','l','2026-12-02T00:00:00.000Z',500),('b','o','l','2026-12-01T10:00:00.000Z',300);
    `);
    const query = db.prepare(salesSql(false));
    const args = { tenant:'a', sites:'["w"]', start:'2026-12-01T00:00:00.000Z', end:'2026-12-02T00:00:00.000Z' };
    assert.deepEqual(query.all({...args, sites:'[]'}),[]);
    const result = salesReport(query.all(args),'2026-12-01','2026-12-01');
    assert.equal(result.lines.length,1);
    assert.deepEqual(result.totals,[{ currency:'EUR', missing:0, amounts:{ net:'-2',tax:'0',gross:'-2' } }]);
    const csv = salesCsv(result);
    assert.ok(csv.includes("\"'=1+1\""));
    assert.ok(csv.includes('"1","0","0.5","0.5"') && csv.endsWith('"-2","0","-2"\r\n'));
    const next = salesReport(query.all({...args,start:args.end,end:'2026-12-03T00:00:00.000Z'}),'2026-12-02','2026-12-02');
    assert.equal(next.totals[0].amounts.gross,'-4');
    const first = journalDraft(result,'a');
    assert.equal(first.missingTaxProfiles,1);
    assert.deepEqual(first.entries[0].postings,[
      {accountRole:'receivable',side:'credit',minor:'2'},
      {accountRole:'sales',side:'debit',minor:'2'},
    ]);
    assert.equal(journalDraft(next,'a').entries[0].postings[2].minor,'1');
  } finally { db.close(); }
});

test('draft postings balance per entry and reconcile by currency across fractional shipments and returns', () => {
  const rows = Array.from({length:300},(_,i)=>({
    order_line_id:String(i), opening:137*i, shipped:500+i, returned:(i*53)%(138*i+501),
    unit_price_minor:i%17, tax_rate_bps:[0,700,1900,10000][i%4], currency_code:i%3?'EUR':'JPY',
  }));
  const report=salesReport(rows,'2026-12-01','2026-12-10');
  const draft=journalDraft(report,'a');
  assert.deepEqual(draft,journalDraft(report,'a'));
  for (const {currency,amounts} of draft.totals) {
    const sums={sales:0n,output_tax:0n,receivable:0n};
    for (const entry of draft.entries.filter(e=>e.currency===currency)) {
      let balance=0n;
      for (const p of entry.postings) {
        assert.ok(BigInt(p.minor)>0n);
        const signed=BigInt(p.minor)*(p.side==='debit'?1n:-1n);
        balance+=signed;
        sums[p.accountRole]+=signed;
      }
      assert.equal(balance,0n);
    }
    assert.deepEqual(sums,{sales:-BigInt(amounts.net),output_tax:-BigInt(amounts.tax),receivable:BigInt(amounts.gross)});
  }
});

test('sales reports withhold incomplete totals separately per currency and reject invalid history', () => {
  const row = { opening:0, shipped:1000, returned:0, unit_price_minor:100, tax_rate_bps:0, currency_code:'EUR' };
  const report = salesReport([row,{...row, unit_price_minor:null},{...row,currency_code:'USD'}],'a','b');
  assert.equal(report.totals[0].amounts,null);
  assert.throws(()=>journalDraft(report,'a'),{code:'JOURNAL_INCOMPLETE'});
  assert.equal(report.totals[1].amounts.gross,'100');
  assert.throws(()=>salesReport([{...row,returned:2000}],'a','b'),{code:'SALES_HISTORY_INCOMPLETE'});
  assert.throws(()=>salesReport(Array(10001).fill(row),'a','b'),{code:'SALES_REPORT_TOO_LARGE'});
});
