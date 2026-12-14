import {createHash} from 'node:crypto';

// Scope an operator-issued random setup code to one lifecycle of one tenant.
export function resetSetupDigest(tenantId:string,generation:number,code:string) {
  if(!tenantId || !Number.isSafeInteger(generation) || generation<1 || generation>2147483647)
    throw Error('Invalid reset setup scope.');
  return createHash('sha256').update(JSON.stringify(['squirrel-reset-setup-v1',tenantId,generation,code])).digest('hex');
}
