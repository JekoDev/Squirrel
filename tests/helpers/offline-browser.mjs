import * as store from '../../apps/web/src/offline-store.ts';

const queues = [
  ['cycle-count-outbox',store.listOfflineCounts,store.saveOfflineCount],
  ['pick-outbox',store.listOfflinePicks,store.saveOfflinePick],
  ['receipt-outbox',store.listOfflineReceipts,store.saveOfflineReceipt],
  ['putaway-outbox',store.listOfflinePutaway,store.saveOfflinePutaway],
];
const dbName = 'squirrel-browser-cache';
let stage = 'initialization';
function check(value) { if (!value) throw new Error(stage); }
function result(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess = ()=>resolve(request.result);
    request.onerror = ()=>reject(request.error);
  });
}
async function raw(name) {
  const db = await result(indexedDB.open(dbName));
  try { return await result(db.transaction(name).objectStore(name).getAll()); }
  finally { db.close(); }
}

async function verify() {
  const opening = indexedDB.open(dbName,4);
  const entry = {
    tenantId:'main',userId:'user',id:'main::user::token',idempotencyKey:'token',
    status:'queued',body:{sku:'DEMO-SKU'},createdAt:new Date().toISOString(),lastError:null,
  };
  opening.onupgradeneeded = ()=>{
    const db = opening.result;
    db.createObjectStore('snapshots',{keyPath:'id'}).put({
      tenantId:'main',userId:'user',id:'main::user',storedAt:123,snapshot:{count:17},
    });
    for (const [name] of queues) {
      const outbox = db.createObjectStore(name,{keyPath:'id'});
      outbox.createIndex('scope',['tenantId','userId']);
      outbox.add(entry);
    }
  };
  (await result(opening)).close();
  stage = 'interrupted migration preserves existing records';
  const original = crypto.subtle.encrypt.bind(crypto.subtle);
  let calls = 0;
  crypto.subtle.encrypt = (...args) => {
    if (++calls===3) return Promise.reject(new Error('interrupted migration'));
    return original(...args);
  };
  check(await store.prepareOfflineStorage('main','user').then(()=>false,()=>true));
  delete crypto.subtle.encrypt;
  check(calls===3);
  const failedReview = await store.reviewOfflineLogout('main','user');
  check(failedReview.unreadable && failedReview.versions.size===4);
  check((await raw('snapshots'))[0].snapshot.count===17);
  for (const [name] of queues) check((await raw(name))[0].idempotencyKey==='token');
  stage = 'key creation and upgrade';
  await Promise.all([store.prepareOfflineStorage('main','user'),store.prepareOfflineStorage('other','user')]);
  const keys = await raw('offline-keys');
  check(keys.length===2 && keys.every(item=>item.key instanceof CryptoKey && !item.key.extractable));
  check(keys[0].generation !== keys[1].generation);
  stage = 'snapshot migration';
  const restored = await store.readOfflineSnapshot('main','user');
  check(restored.storedAt===123 && restored.snapshot.count===17);
  check(!(await store.readOfflineSnapshot('other','user')));
  check((await raw('snapshots'))[0].ciphertext instanceof ArrayBuffer);
  await store.saveOfflineSnapshot('other','user',{count:24});
  for (const [name,list,save] of queues) {
    stage = name;
    const migrated = await list('main','user');
    check(JSON.stringify(migrated)==='['+JSON.stringify(entry)+']');
    const before = (await raw(name))[0];
    check(before.ciphertext instanceof ArrayBuffer && !before.body && !before.status && !before.idempotencyKey);
    await save({...entry,status:'needs_review'});
    const after = (await raw(name))[0];
    check(after.iv.toString()!==before.iv.toString());
    check((await list('main','user'))[0].status==='needs_review');
    check((await list('other','user')).length===0);
  }
  stage = 'logout review sees all queues and rejects obsolete decisions';
  const review = await store.reviewOfflineLogout('main','user');
  check(review.pending===4 && !review.unreadable);
  await store.saveOfflineReceipt({...entry,status:'submitted'});
  check(await store.clearOfflineUserData('main','user',review).then(()=>false,e=>e instanceof store.OfflineQueueChangedError));
  check((await store.readOfflineSnapshot('main','user')).snapshot.count===17);
  check((await store.listOfflineReceipts('main','user'))[0].status==='submitted');
  const next = await store.reviewOfflineLogout('main','user');
  check(next.pending===3 && !next.unreadable);
  await store.saveOfflinePick({...entry,id:'main::user::extra',idempotencyKey:'extra'});
  check(await store.clearOfflineUserData('main','user',next).then(()=>false,e=>e instanceof store.OfflineQueueChangedError));
  check((await store.listOfflinePicks('main','user')).length===2);
  await store.deleteOfflinePick('main::user::extra');
  stage = 'unreadable queue fails closed';
  const db = await result(indexedDB.open(dbName));
  const corrupted = (await raw('cycle-count-outbox'))[0];
  new Uint8Array(corrupted.ciphertext)[0] ^= 1;
  await result(db.transaction('cycle-count-outbox','readwrite').objectStore('cycle-count-outbox').put(corrupted));
  db.close();
  check(await store.listOfflineCounts('main','user').then(()=>false,()=>true));
  check((await store.listOfflinePicks('main','user')).length===1);
  check((await store.reviewOfflineLogout('main','user')).unreadable);
  stage = 'scope cleanup and late writes';
  await store.clearOfflineUserData('main','user');
  check((await raw('offline-keys')).length===1);
  check(!(await store.readOfflineSnapshot('main','user')));
  for (const [,list,save] of queues) {
    check((await list('main','user')).length===0);
    check(await save(entry).then(()=>false,()=>true));
  }
  check((await store.readOfflineSnapshot('other','user')).snapshot.count===24);
  await store.clearOfflineUserData('other','user');
  check((await raw('offline-keys')).length===0);
  stage='late reconnect cannot provision a key for a retired session';
  let checked=false;
  await store.prepareOfflineStorage('main','user',()=>{checked=true;return false;});
  check(checked && (await raw('offline-keys')).length===0);
}

verify().then(()=> 'passed',()=>stage).then(status=>fetch('/result',{method:'POST',body:status}));
