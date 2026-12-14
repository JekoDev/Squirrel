import test from 'node:test';
import assert from 'node:assert/strict';
import { shipmentQuestion, shipmentPeriodQuestion, salesMoney } from '../packages/domain/src/index.ts';

test('German dates work directly and in scoped shipment replies without altering date-shaped warehouse codes',()=>{
  const warehouseCode='01.01.2024';
  const original='Versandwerte Lager '+warehouseCode;
  const history=[{role:'user',content:original},{role:'assistant',content:shipmentQuestion(original,[],'de').question}];
  const input='vom 1.2.2024 bis 29.02.2024';
  const expected={warehouseCode,period:'custom',from:'2024-02-01',to:'2024-02-29'};
  assert.deepEqual(shipmentQuestion(input,history,'de'),expected);
  assert.deepEqual(shipmentQuestion(original+' '+input,[],'de'),expected);
  for (const invalid of ['29.02.2025 bis 01.03.2025','02.03.2025 bis 01.03.2025','01.01.2024 bis 01.01.2025'])
    assert.ok(shipmentQuestion(invalid,history,'de').question);
});

test('shipment report preserves explicit dates and rejects unsupported filters or ambiguous periods', () => {
  const ask = message => shipmentQuestion(message, [], 'de');
  assert.deepEqual(ask('Zeige mir die Versandwerte vom 2026-03-01 bis 2026-03-31 im Lager WH-NORTH.'), {
    period:'custom', from:'2026-03-01', to:'2026-03-31', warehouseCode:'WH-NORTH',
  });
  assert.equal(ask('Versandwerte letzte 7 Tage Lager WH-MAIN').period,'last_7_days');
  assert.equal(ask("Show yesterday's shipment values").period,'yesterday');
  for (const prompt of ['Versandwerte heute und gestern','Versandwerte WH-A WH-B heute',
    'Shipment values today for SKU A','Shipment values 2026-01-01','Versandwerte heute 2026-02-02']) {
    assert.ok(ask(prompt).question,prompt);
  }
  assert.equal(ask('Show movement report today'),null);
});

test('numbered shipment replies only use the immediately preceding matching question', () => {
  const history = [{ role:'user', content:'Shipment values warehouse WH-MAIN' },
    { role:'assistant', content:shipmentPeriodQuestion.en }];
  for (const [i, period] of ['today','yesterday','last_7_days','last_30_days','previous_month'].entries()) {
    const answer = shipmentQuestion(String(i+1),history,'en');
    assert.equal(answer.period,period);
    assert.equal(answer.warehouseCode,'WH-MAIN');
  }
  assert.equal(shipmentQuestion('1',[],'en'),null);
  assert.equal(shipmentQuestion('2',history.concat({role:'assistant',content:'Other question?'}),'en'),null);
});

test('report and assistant share precise localized amounts including negative cents', () => {
  assert.match(salesMoney('-1','EUR','de'), /^-0,01/);
  assert.match(salesMoney('900719925474099301','EUR','en'), /9,007,199,254,740,993\.01/);
});
