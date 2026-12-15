import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initial, apply, restore, reserved, purge} from '../apps/web/demo/state.ts';

test('demo name policy survives replay and applies to archived products, creates and renames',()=>{
  const item={kind:'create',sku:'PINE-42',name:'Weiße Vase'};
  const duplicate={...item,sku:'PINE-43',name:'WEISSE  VASE'};
  const block={kind:'namePolicy',allowDuplicates:false};
  assert.throws(()=>apply(initial(),block,'operator'),/permission/);
  assert.throws(()=>restore(JSON.stringify([{...block,allowDuplicates:'false'}])),/policy/);
  const old=restore(JSON.stringify([item,duplicate,block])).state;
  assert.equal(apply(old,{...duplicate,kind:'rename',name:'Weiße Vase'}).stock.at(-1).name,'Weiße Vase');
  const actions=[item,{kind:'archive',sku:item.sku},block];
  const {state}=restore(JSON.stringify(actions));
  assert.equal(state.allowDuplicates,false);
  assert.throws(()=>apply(state,duplicate),/duplicate name/);
  assert.throws(()=>apply(state,{...duplicate,kind:'rename',sku:'MOSS-001'}),/duplicate name/);
  assert.throws(()=>restore(JSON.stringify([...actions,duplicate])),/duplicate name/);
  const cleared=purge(actions,item.sku,item.sku,'admin');
  assert.equal(cleared.state.allowDuplicates,false);
  assert.equal(apply(cleared.state,duplicate).stock.at(-1).sku,duplicate.sku);
  assert.equal(restore(null).state.allowDuplicates,true);
});

test('only the simulated admin can purge an archived, unused product including its cached edits',()=>{
  const sku='TEMP-001';
  const created={kind:'create',sku,name:'Temporary'};
  const archive={kind:'archive',sku};
  const actions=[created,{kind:'rename',sku,name:'Changed'},archive];
  const {state}=restore(JSON.stringify(actions));
  assert.throws(()=>apply(initial(),created,'operator'));
  assert.throws(()=>apply(state,{kind:'reactivate',sku},'operator'));
  assert.throws(()=>apply(state,{kind:'receive',sku,bin:0,qty:1}));
  assert.throws(()=>purge(actions,sku,sku,'operator'));
  assert.throws(()=>purge(actions,sku,'wrong','admin'));
  assert.throws(()=>purge([created],sku,sku,'admin'));
  assert.deepEqual(purge(actions,sku,sku,'admin'),{state:initial(),actions:[]});
  const used=[created,{kind:'receive',sku,bin:0,qty:1}];
  assert.throws(()=>restore(JSON.stringify([...used,archive])));
  used.push({kind:'reserve',sku,bin:0,qty:1,customer:'Demo'},{kind:'ship',index:1},archive);
  assert.throws(()=>purge(used,sku,sku,'admin'),/history/);
});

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
