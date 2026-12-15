import { createOfflineKey, sealRecord, unsealRecord, OfflineStorageError, type RecordScope, type EncryptedRecord, type OfflineKey } from './offline-crypto.ts';
import type { OfflineCountEntry, OfflinePickEntry, OfflinePutawayEntry, OfflineReceiptEntry } from './offline-sync.ts';

const DATABASE_NAME = 'squirrel-browser-cache';
const DATABASE_VERSION = 5;
const SNAPSHOTS = 'snapshots';
const COUNTS = 'cycle-count-outbox';
const PICKS = 'pick-outbox';
const RECEIPTS = 'receipt-outbox';
const PUTAWAYS = 'putaway-outbox';

type CachedSnapshot<T> = { id: string; tenantId: string; userId: string; storedAt: number; snapshot: T };

function identityKey(tenantId: string, userId: string): string {
  return `${encodeURIComponent(tenantId)}::${encodeURIComponent(userId)}`;
}

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in globalThis)) return Promise.reject(new Error('Browser storage is unavailable.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      const keys = database.createObjectStore(KEYS);
      if (event.oldVersion > 0) keys.put('1',MIGRATION);
      if (!database.objectStoreNames.contains(SNAPSHOTS)) database.createObjectStore(SNAPSHOTS, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(COUNTS)) {
        const store = database.createObjectStore(COUNTS, { keyPath: 'id' });
        store.createIndex('scope', ['tenantId', 'userId'], { unique: false });
      }
      if (!database.objectStoreNames.contains(PICKS)) {
        const store = database.createObjectStore(PICKS, { keyPath: 'id' });
        store.createIndex('scope', ['tenantId', 'userId'], { unique: false });
      }
      if (!database.objectStoreNames.contains(RECEIPTS)) {
        const store = database.createObjectStore(RECEIPTS, { keyPath: 'id' });
        store.createIndex('scope', ['tenantId', 'userId'], { unique: false });
      }
      if (!database.objectStoreNames.contains(PUTAWAYS)) {
        const store = database.createObjectStore(PUTAWAYS, { keyPath: 'id' });
        store.createIndex('scope', ['tenantId', 'userId'], { unique: false });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('Browser storage could not be opened.'));
    request.onblocked = () => reject(new Error('Browser storage is busy in another tab.'));
  });
}

async function transact<T>(storeName: string, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      let result: T;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error ?? new Error('Browser storage request failed.'));
      transaction.oncomplete = () => resolve(result!);
      transaction.onerror = () => reject(transaction.error ?? new Error('Browser storage transaction failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Browser storage transaction was aborted.'));
    });
  } finally {
    database.close();
  }
}

const KEYS = 'offline-keys';
const DATA = [SNAPSHOTS, COUNTS, PICKS, RECEIPTS, PUTAWAYS];
const MIGRATION = 'pending-v4';

function finish(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve,reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new OfflineStorageError());
  });
}

// WebCrypto awaits cannot run inside a live IndexedDB transaction. Prepare the
// ciphertext first, then commit every store and key in one transaction. Other
// tabs may race to migrate, but only the holder of the current marker can write.
async function migrateLegacyData(db: IDBDatabase): Promise<void> {
  for (;;) {
    const marker: string | undefined = await transact(KEYS, 'readonly', store => store.get(MIGRATION));
    if (!marker) return;
    const keys = new Map<string,OfflineKey>();
    const prepared: Array<[string,EncryptedRecord]> = [];
    for (const name of DATA) {
      const rows: RecordScope[] = await transact(name,'readonly',store=>store.getAll());
      for (const row of rows) {
        const scope = identityKey(row.tenantId,row.userId);
        const secret = keys.get(scope) ?? await createOfflineKey();
        keys.set(scope,secret);
        prepared.push([name,await sealRecord(name,row,secret)]);
      }
    }
    const tx = db.transaction([...DATA,KEYS],'readwrite');
    const done = finish(tx);
    const store = tx.objectStore(KEYS);
    const current = store.get(MIGRATION);
    current.onsuccess = () => {
      if (current.result !== marker) return;
      for (const [scope,secret] of keys) store.add(secret,scope);
      for (const [name,row] of prepared) tx.objectStore(name).put(row);
      store.delete(MIGRATION);
    };
    await done;
  }
}

let migration: Promise<void> | undefined;
async function ensureMigrated() {
  migration ??= openDatabase().then(async db=>{
    try { await migrateLegacyData(db); } finally { db.close(); }
  }).catch(error=>{ migration = undefined; throw error; });
  await migration;
}

async function getKey(scope: string): Promise<OfflineKey | undefined> {
  await ensureMigrated();
  return transact(KEYS,'readonly',store=>store.get(scope));
}

// Only a verified online session may initialize a key. Queued writes cannot
// recreate a deleted key after logout or an account switch.
export async function prepareOfflineStorage(tenantId: string,userId: string,stillCurrent=()=>true) {
  const scope = identityKey(tenantId,userId);
  if (await getKey(scope)) return;
  const secret = await createOfflineKey();
  const db = await openDatabase();
  try {
    const tx = db.transaction([KEYS,...DATA],'readwrite');
    const done = finish(tx);
    const keys = tx.objectStore(KEYS);
    const existing = keys.get(scope);
    existing.onsuccess = () => {
      if (existing.result || !stillCurrent()) return;
      // Do not shadow orphaned ciphertext with an unrelated replacement key.
      for (const name of DATA) {
        const store = tx.objectStore(name);
        const count = name===SNAPSHOTS ? store.count(scope) : store.index('scope').count([tenantId,userId]);
        count.onsuccess = () => { if (count.result) tx.abort(); };
      }
      keys.add(secret,scope);
    };
    await done;
  } finally { db.close(); }
}

async function saveProtected(name: string, value: RecordScope): Promise<IDBValidKey> {
  const scope = identityKey(value.tenantId,value.userId);
  const secret = await getKey(scope);
  if (!secret) throw new OfflineStorageError();
  const row = await sealRecord(name,value,secret);
  const db = await openDatabase();
  try {
    const tx = db.transaction([name,KEYS],'readwrite');
    const done = finish(tx);
    const current = tx.objectStore(KEYS).get(scope);
    current.onsuccess = () => {
      if (current.result?.generation !== secret.generation) tx.abort();
      else tx.objectStore(name).put(row);
    };
    await done;
    return row.id;
  } finally { db.close(); }
}

async function loadProtected<T extends RecordScope>(name: string,tenantId: string,userId: string): Promise<T[]> {
  try {
    const scope = identityKey(tenantId,userId);
    const secret = await getKey(scope);
    const rows: EncryptedRecord[] = name === SNAPSHOTS
      ? await transact(name,'readonly',store=>store.getAll(scope))
      : await transact(name,'readonly',store=>store.index('scope').getAll([tenantId,userId]));
    if (!rows.length) return [];
    if (!secret) throw new OfflineStorageError();
    return await Promise.all(rows.map(row=>{
      if (row.tenantId !== tenantId || row.userId !== userId) throw new OfflineStorageError();
      return unsealRecord<T>(name,row,secret);
    }));
  } catch { throw new OfflineStorageError(); }
}

export function saveOfflineSnapshot<T>(tenantId: string, userId: string, snapshot: T): Promise<IDBValidKey> {
  const record: CachedSnapshot<T> = { id: identityKey(tenantId, userId), tenantId, userId, storedAt: Date.now(), snapshot };
  return saveProtected(SNAPSHOTS,record);
}

export function readOfflineSnapshot<T>(tenantId: string, userId: string): Promise<CachedSnapshot<T> | undefined> {
  return loadProtected<CachedSnapshot<T>>(SNAPSHOTS,tenantId,userId).then(rows=>rows[0]);
}

export function deleteOfflineSnapshot(tenantId: string, userId: string): Promise<undefined> {
  return transact(SNAPSHOTS, 'readwrite', (store) => store.delete(identityKey(tenantId, userId)));
}

const OUTBOXES = [COUNTS, PICKS, RECEIPTS, PUTAWAYS];

export class OfflineQueueChangedError extends Error {}

type LogoutReview = {
  pending: number;
  unreadable: boolean;
  generation: string | undefined;
  versions: Set<string>;
};

// Every protected write uses a fresh IV, including status changes. Comparing
// these versions inside the delete transaction also covers concurrent tabs.
function rowVersion(name: string, record: EncryptedRecord): string {
  return JSON.stringify([name,record.id,record.iv?.toString()]);
}

export async function reviewOfflineLogout(tenantId: string,userId: string): Promise<LogoutReview> {
  // Logout must still be able to warn about and remove legacy records when
  // a previous migration failed or WebCrypto is no longer available.
  const secret: OfflineKey | undefined = await transact(KEYS,'readonly',store=>store.get(identityKey(tenantId,userId)));
  const review: LogoutReview = {pending:0,unreadable:false,generation:secret?.generation,versions:new Set()};
  for (const name of OUTBOXES) {
    const rows: EncryptedRecord[] = await transact(name,'readonly',store=>store.index('scope').getAll([tenantId,userId]));
    for (const row of rows) {
      review.versions.add(rowVersion(name,row));
      try {
        if (!secret) throw new OfflineStorageError();
        const value = await unsealRecord<RecordScope & {status:string}>(name,row,secret);
        if (value.status !== 'submitted') review.pending++;
      } catch {
        review.unreadable = true;
      }
    }
  }
  return review;
}

/** Remove every browser-local record belonging to one tenant/user scope. */
export async function clearOfflineUserData(tenantId: string, userId: string, review?: LogoutReview): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([...DATA, KEYS], 'readwrite');
      const keys = transaction.objectStore(KEYS);
      let changed = false;
      const abortChanged = () => {
        changed = true;
        transaction.abort();
      };
      if (review) {
        const current = keys.get(identityKey(tenantId,userId));
        current.onsuccess = () => {
          if (current.result?.generation !== review.generation) abortChanged();
        };
      }
      keys.delete(identityKey(tenantId,userId));
      const pending = keys.get(MIGRATION);
      pending.onsuccess = () => {
        if (pending.result) keys.put(String(Number(pending.result)+1),MIGRATION);
      };
      transaction.objectStore(SNAPSHOTS).delete(identityKey(tenantId, userId));
      for (const storeName of OUTBOXES) {
        const request = transaction.objectStore(storeName).index('scope').openCursor([tenantId, userId]);
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            if (review && !review.versions.has(rowVersion(storeName,cursor.value))) {
              abortChanged();
              return;
            }
            cursor.delete();
            cursor.continue();
          }
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(changed ? new OfflineQueueChangedError() : transaction.error ?? new OfflineStorageError());
    });
  } finally {
    database.close();
  }
}

export function saveOfflineCount(entry: OfflineCountEntry): Promise<IDBValidKey> {
  return saveProtected(COUNTS,entry);
}

export async function listOfflineCounts(tenantId: string, userId: string): Promise<OfflineCountEntry[]> {
  return loadProtected(COUNTS,tenantId,userId);
}

export function deleteOfflineCount(id: string): Promise<undefined> {
  return transact(COUNTS, 'readwrite', (store) => store.delete(id));
}

export function saveOfflinePick(entry: OfflinePickEntry): Promise<IDBValidKey> {
  return saveProtected(PICKS,entry);
}

export async function listOfflinePicks(tenantId: string, userId: string): Promise<OfflinePickEntry[]> {
  return loadProtected(PICKS,tenantId,userId);
}

export function deleteOfflinePick(id: string): Promise<undefined> {
  return transact(PICKS, 'readwrite', (store) => store.delete(id));
}

export function saveOfflineReceipt(entry: OfflineReceiptEntry): Promise<IDBValidKey> {
  return saveProtected(RECEIPTS,entry);
}

export async function listOfflineReceipts(tenantId: string, userId: string): Promise<OfflineReceiptEntry[]> {
  return loadProtected(RECEIPTS,tenantId,userId);
}

export function deleteOfflineReceipt(id: string): Promise<undefined> {
  return transact(RECEIPTS, 'readwrite', (store) => store.delete(id));
}

export function saveOfflinePutaway(entry: OfflinePutawayEntry): Promise<IDBValidKey> {
  return saveProtected(PUTAWAYS,entry);
}

export async function listOfflinePutaway(tenantId: string, userId: string): Promise<OfflinePutawayEntry[]> {
  return loadProtected(PUTAWAYS,tenantId,userId);
}

export function deleteOfflinePutaway(id: string): Promise<undefined> {
  return transact(PUTAWAYS, 'readwrite', (store) => store.delete(id));
}
