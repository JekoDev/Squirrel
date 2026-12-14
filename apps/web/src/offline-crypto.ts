export type RecordScope = { id: string; tenantId: string; userId: string };
export type OfflineKey = { generation: string; key: CryptoKey };
export type EncryptedRecord = RecordScope & {
  version: 1;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
};

export class OfflineStorageError extends Error {
  constructor() { super('Protected offline storage is unavailable.'); }
}

export async function createOfflineKey(): Promise<OfflineKey> {
  const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256}, false, ['encrypt','decrypt']);
  return {generation:crypto.randomUUID(),key};
}

function context(store: string, scope: RecordScope, generation: string) {
  return new TextEncoder().encode(JSON.stringify(['squirrel',1,store,scope.tenantId,scope.userId,scope.id,generation]));
}

export async function sealRecord(store: string, value: RecordScope, secret: OfflineKey): Promise<EncryptedRecord> {
  const {id,tenantId,userId} = value;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name:'AES-GCM',iv,additionalData:context(store,value,secret.generation),
  },secret.key,new TextEncoder().encode(JSON.stringify(value)));
  return {id,tenantId,userId,version:1,iv,ciphertext};
}

export async function unsealRecord<T extends RecordScope>(
  store: string, record: EncryptedRecord, secret: OfflineKey,
): Promise<T> {
  if (record.version !== 1 || record.iv?.byteLength !== 12) throw new OfflineStorageError();
  const data = await crypto.subtle.decrypt({
    name:'AES-GCM',iv:record.iv,additionalData:context(store,record,secret.generation),
  },secret.key,record.ciphertext);
  const value = JSON.parse(new TextDecoder().decode(data)) as T;
  if (value.id !== record.id || value.tenantId !== record.tenantId || value.userId !== record.userId) {
    throw new OfflineStorageError();
  }
  return value;
}
