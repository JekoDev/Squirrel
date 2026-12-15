import assert from 'node:assert/strict';
import test from 'node:test';
import {handlingCommand} from '../packages/domain/src/handling.ts';

test('handling instructions preserve exact identifiers and require one unambiguous target',()=>{
  assert.deepEqual(handlingCommand(' Markiere   Artikel a-2   Charge L/01 ALS  Ätzend '),
    {sku:'a-2',target:'lot',lotCode:'L/01',marker:'corrosive',action:'add'});
  for(const message of ['Remove marker fragile from SKU A','Entferne zerbrechlich von Artikel A']){
    assert.deepEqual(handlingCommand(message),{sku:'A',target:'product',marker:'fragile',action:'remove'});
  }
  for(const message of ['Mark SKU A and SKU B as fragile','Remove marker from SKU A',
    'Mark SKU A\nas fragile','Mark SKU A as unknown','Mark SKU A as fragile as radioactive',
    'Remove fragile from SKU A lot B lot C','Mark SKU A'+' '.repeat(100_000)+'as fragile',
    'Remove fragile from '+' '.repeat(100_000)+'SKU A']){
    assert.equal(handlingCommand(message),'clarify');
  }
  assert.equal(handlingCommand('Show SKU A'),null);
});
