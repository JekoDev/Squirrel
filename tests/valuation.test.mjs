import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { stockValuation, valuationSql } from '../apps/api/src/valuation.ts';
import { valuationQuestion } from '@squirrel/domain';

test('local valuation preserves the warehouse through numbered choices and repeated date corrections',()=>{
  const history=[];
  function ask(content) {
    const reply=valuationQuestion(content,'de',history);
    if (reply?.question) history.push({role:'user',content},{role:'assistant',content:reply.question});
    return reply;
  }
  assert.deepEqual(ask('Wie hoch war der Lagerwert im Lager WH-MAIN am 31.12.2025?'),
    {warehouseCode:'WH-MAIN',asOf:'2025-12-31'});
  const prompt=ask('Lagerwert Lager WH-1 oder Lager WH-2 am 31.2.2025').question;
  assert.match(prompt,/1\) WH-1\n2\) WH-2/);
  assert.equal(ask('9').question,prompt);
  assert.match(ask('2)').question,/WH-2.*TT.MM.JJJJ/);
  assert.match(ask('29.2.2025').question,/WH-2/);
  assert.deepEqual(ask('29.2.2024'),{warehouseCode:'WH-2',asOf:'2024-02-29'});
  assert.equal(valuationQuestion('1','de',[]),null);
  assert.equal(valuationQuestion('1','de',[history[0],{role:'assistant',content:prompt+'!'}]),null);
  assert.equal(valuationQuestion('1','de',[...history,{role:'assistant',content:'Other'}]),null);
  assert.ok(valuationQuestion('Lagerwert Lager A und B am 01.01.2020','de').question);
  assert.deepEqual(valuationQuestion('Lagerwert Lager 31.12.2025','de'),{warehouseCode:'31.12.2025',asOf:undefined});
});

test('valuation questions distinguish ISO-shaped warehouse codes and clarify invalid or multiple dates',()=>{
  assert.deepEqual(valuationQuestion('Stock value warehouse 2000-01-01 as of 2020-03-01','en'),
    {warehouseCode:'2000-01-01',asOf:'2020-03-01'});
  assert.deepEqual(valuationQuestion('Lagerwert am 2020-02-29 Lager WH-1','de'),
    {warehouseCode:'WH-1',asOf:'2020-02-29'});
  for (const date of ['9999-12-31','2020-02-30','2020-01-01 2020-01-02']) {
    assert.ok(valuationQuestion('Lagerwert am '+date,'de').question);
  }
});

test('closing stock reconciles both sides of transfers, rejects drift and respects UTC cost cutoffs',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE warehouses(tenant_id,id,code);
      CREATE TABLE locations(tenant_id,id,warehouse_id);
      CREATE TABLE products(tenant_id,id,sku,uom);
      CREATE TABLE stock_balances(tenant_id,location_id,product_id,on_hand_milli);
      CREATE TABLE inventory_movements(tenant_id,id,product_id,source_location_id,destination_location_id,quantity_milli,created_at);
      CREATE TABLE purchase_orders(tenant_id,id,warehouse_id,order_number);
      CREATE TABLE purchase_order_lines(tenant_id,id,purchase_order_id,product_id,supplier_unit_cost_minor,supplier_currency_code,uom_snapshot);
      CREATE TABLE purchase_receipt_lines(tenant_id,id,purchase_order_id,purchase_order_line_id,received_at,inventory_movement_id);
      INSERT INTO warehouses VALUES ('a','1','N'),('a','2','S');
      INSERT INTO locations VALUES ('a','x','1'),('a','y','1'),('a','z','2');
      INSERT INTO products VALUES ('a','p','SKU','kg');
      INSERT INTO inventory_movements VALUES
        ('a','first','p',NULL,'x',5000,'2026-02-01T10:00:00.000Z'),
        ('a','putaway','p','x','y',4000,'2026-02-01T11:00:00.000Z'),
        ('a','transfer','p','y','z',1000,'2026-02-01T23:59:59.999Z'),
        ('a','new','p',NULL,'x',2500,'2026-02-02T00:00:00.000Z'),
        ('a','ship','p','y',NULL,3000,'2026-02-02T00:00:00.001Z'),
        ('b','unrelated','p',NULL,'x',9000,'2026-02-01T12:00:00.000Z');
      INSERT INTO stock_balances VALUES ('a','x','p',3500),('a','z','p',1000);
      INSERT INTO purchase_orders VALUES ('a','old','1','OLD'),('a','new','1','NEW');
      INSERT INTO purchase_order_lines VALUES ('a','i','old','p',100,'EUR','kg'),('a','j','new','p',225,'EUR','kg');
      INSERT INTO purchase_receipt_lines VALUES
        ('a','1','old','i','2026-02-01T10:00:00.000Z','first'),
        ('a','2','new','j','2026-02-02T00:00:00.000Z','new');
    `);
    const query=db.prepare(valuationSql(false,true));
    const read=(end='2026-02-02',sites=['1'])=>stockValuation(query.all({tenant:'a',sites:JSON.stringify(sites),end:end+'T00:00:00.000Z'}));
    const day=read();
    assert.equal(day.lines.length,1);
    assert.equal(day.lines[0].quantity,'4');
    assert.equal(day.lines[0].source.order,'OLD');
    assert.equal(day.lines[0].valueMinor,'400');
    assert.equal(read('2026-02-02',['2']).lines[0].status,'no_receipt');
    const next=read('2026-02-03');
    assert.equal(next.lines[0].quantity,'3.5');
    assert.equal(next.lines[0].valueMinor,'788');
    db.exec("UPDATE stock_balances SET on_hand_milli=999 WHERE location_id='z'");
    assert.equal(read().lines[0].valueMinor,'400');
    assert.throws(()=>read('2026-02-02',['2']),{code:'VALUATION_HISTORY_INCOMPLETE'});
    db.exec("UPDATE inventory_movements SET created_at='2026-02-03T00:00:00.000Z' WHERE id='first'");
    assert.throws(()=>read(),{code:'VALUATION_HISTORY_INCOMPLETE'});
  } finally { db.close(); }
});

test('valuation selects latest local receipt, never an older price or another warehouse or tenant', () => {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE warehouses(tenant_id,id,code);
      CREATE TABLE products(tenant_id,id,sku,uom);
      CREATE TABLE locations(tenant_id,id,warehouse_id);
      CREATE TABLE stock_balances(tenant_id,location_id,product_id,on_hand_milli);
      CREATE TABLE purchase_orders(tenant_id,id,warehouse_id,order_number);
      CREATE TABLE purchase_order_lines(tenant_id,id,purchase_order_id,product_id,supplier_unit_cost_minor,supplier_currency_code,uom_snapshot);
      CREATE TABLE purchase_receipt_lines(tenant_id,id,purchase_order_id,purchase_order_line_id,received_at);
      INSERT INTO warehouses VALUES ('a','1','N'),('a','2','S'),('b','1','hidden');
      INSERT INTO locations VALUES ('a','x','1'),('a','y','1'),('a','z','2'),('b','x','1');
      INSERT INTO products VALUES ('a','p','SKU','kg'),('b','p','hidden','kg');
      INSERT INTO stock_balances VALUES ('a','x','p',250),('a','y','p',250),('a','z','p',2000),('b','x','p',100000);
      INSERT INTO purchase_orders VALUES ('a','old','1','OLD'),('a','new','1','NEW'),('a','other','2','OTHER'),('b','new','1','HIDDEN');
      INSERT INTO purchase_order_lines VALUES ('a','i','old','p',100,'EUR','kg'),('a','j','new','p',NULL,NULL,'kg'),
        ('a','k','other','p',800,'JPY','kg'),('b','j','new','p',999,'EUR','kg');
      INSERT INTO purchase_receipt_lines VALUES ('a','a','old','i','2026-01-01'),('a','b','new','j','2026-01-02'),
        ('a','c','other','k','2026-01-03'),('b','d','new','j','2026-01-04');
    `);
    const query=db.prepare(valuationSql(false));
    const read=sites=>stockValuation(query.all({tenant:'a',sites:JSON.stringify(sites)}));
    assert.deepEqual(read([]).lines,[]);
    const local=read(['1']);
    assert.equal(local.lines.length,1);
    assert.equal(local.lines[0].quantity,'0.5');
    assert.equal(local.lines[0].source.order,'NEW');
    assert.equal(local.lines[0].status,'no_cost');
    assert.deepEqual(local.subtotals,[]);
    db.exec("UPDATE purchase_order_lines SET supplier_unit_cost_minor=225,supplier_currency_code='EUR' WHERE tenant_id='a' AND id='j'");
    assert.deepEqual(read(['1','2']).subtotals,[{currency:'EUR',valueMinor:'113'},{currency:'JPY',valueMinor:'1600'}]);
    db.exec("UPDATE products SET uom='g' WHERE tenant_id='a'");
    assert.equal(read(['1']).lines[0].status,'unit_changed');
    assert.equal(read(['1','2']).missing,2);
  } finally { db.close(); }
});

test('valuation preserves zero costs and large integer products without float conversions',()=>{
  const base={quantity:'9000000000000',currency:'EUR',receipt_id:'a',received_at:'2026-01-01',uom_snapshot:'kg',uom:'kg'};
  const report=stockValuation([{...base,cost:0},{...base,cost:'9000000000000'},{...base,receipt_id:null}]);
  assert.equal(report.lines[0].valueMinor,'0');
  assert.equal(report.lines[2].status,'no_receipt');
  assert.equal(report.missing,1);
  assert.equal(report.subtotals[0].valueMinor,'81000000000000000000000');
  assert.throws(()=>stockValuation(Array(10001).fill(base)),{code:'VALUATION_TOO_LARGE'});
});
