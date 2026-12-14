import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initial, apply, restore, reserved} from '../apps/web/demo/state.ts';

test('preview receipts, transfers and shipments replay in a separate workspace',()=>{
  const actions=[
    {kind:'create',sku:'PINE-042',name:'Pine mug'},
    {kind:'receive',sku:'PINE-042',bin:0,qty:10},
    {kind:'transfer',sku:'PINE-042',bin:0,qty:7},
    {kind:'reserve',sku:'PINE-042',bin:1,qty:6,customer:'Test'}
  ];
  const {state}=restore(JSON.stringify(actions));
  assert.deepEqual(state.stock.at(-1).balances,[3,7]);
  assert.equal(reserved(state,'PINE-042',1),6);
  assert.throws(()=>apply(state,{kind:'transfer',bin:1,qty:2,sku:'PINE-042'}));
  const shipped=apply(state,{kind:'ship',index:1});
  assert.deepEqual(shipped.stock.at(-1).balances,[3,1]);
  assert.equal(reserved(shipped,'PINE-042',1),0);
  assert.throws(()=>apply(shipped,{kind:'ship',index:1}));
  assert.deepEqual(state.stock.at(-1).balances,[3,7]);
  assert.deepEqual(restore(null).state,initial());
  assert.equal(initial().stock.length,4);
});
test('preview rejects invalid stored operations without changing the seed',()=>{
  const seed=initial();
  for(const action of [{kind:'create',sku:'MOSS-001',name:'Duplicate'}, {kind:'login'},
    {kind:'receive',sku:'MOSS-001',bin:3,qty:1},{kind:'ship',index:-1},
    ...[-1,0,1.5,100000,'1'].map(qty=>({kind:'receive',sku:'MOSS-001',bin:0,qty}))]){
    assert.throws(()=>restore(JSON.stringify([action])));
  }
  assert.throws(()=>restore('bad'));
  assert.throws(()=>restore(JSON.stringify(Array(501).fill({kind:'receive',sku:'MOSS-001',bin:0,qty:1}))));
  assert.deepEqual(initial(),seed);
});
