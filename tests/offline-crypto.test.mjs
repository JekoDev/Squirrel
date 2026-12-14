import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineKey, sealRecord, unsealRecord } from '../apps/web/src/offline-crypto.ts';

const row = {id:'row',tenantId:'tenant',userId:'worker',body:{sku:'BOX-1',quantity:'2'},status:'queued'};
test('offline storage uses non-exportable keys and a fresh IV for each write',async()=>{
  const secret = await createOfflineKey();
  assert.equal(secret.key.extractable,false);
  await assert.rejects(crypto.subtle.exportKey('raw',secret.key));
  const first = await sealRecord('counts',row,secret);
  const second = await sealRecord('counts',row,secret);
  assert.notDeepEqual(first.iv,second.iv);
  assert.notDeepEqual(first.ciphertext,second.ciphertext);
  assert.deepEqual(Object.keys(first).sort(),['ciphertext','id','iv','tenantId','userId','version']);
  assert.deepEqual(await unsealRecord('counts',first,structuredClone(secret)),row);
});

test('record authentication binds the store, scope, generation and row ID',async()=>{
  const secret = await createOfflineKey();
  const sealed = await sealRecord('counts',row,secret);
  for (const change of [{id:'different'},{tenantId:'other'},{userId:'other'},{version:2},{iv:new Uint8Array(11)}]) {
    await assert.rejects(unsealRecord('counts',{...sealed,...change},secret));
  }
  await assert.rejects(unsealRecord('receipts',sealed,secret));
  await assert.rejects(unsealRecord('counts',sealed,await createOfflineKey()));
  await assert.rejects(unsealRecord('counts',sealed,{...secret,generation:'other'}));
  await assert.rejects(unsealRecord('counts',row,secret));
  new Uint8Array(sealed.ciphertext)[0] ^= 1;
  await assert.rejects(unsealRecord('counts',sealed,secret));
});
