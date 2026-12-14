import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {DomainError} from '@squirrel/domain';
import type {AuthPrincipal} from './auth.ts';

export function maintenanceKey(file:string) {
  if(!isAbsolute(file) || !file.endsWith('.key')) throw Error('Expected an absolute maintenance key path.');
  const info=statSync(file);
  if(!info.isFile() || info.size>66 || (process.platform!=='win32' && (info.mode&0o077)!==0))
    throw Error('Expected a private maintenance key file.');
  const hex=readFileSync(file,'utf8').trim();
  if(!/^[a-f0-9]{64}$/i.test(hex) || hex.toLowerCase()===process.env.SQUIRREL_TOTP_KEY?.toLowerCase())
    throw Error('Use an independent 32-byte maintenance key.');
  return Buffer.from(hex,'hex');
}

export function sealMessage(key:Buffer,context:string,value:unknown) {
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from('squirrel-maintenance-v1/'+context));
  return Buffer.concat([nonce,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}

export function openMessage(key:Buffer,context:string,encoded:string) {
  if(encoded.length>16384) throw Error('Message too large.');
  const data=Buffer.from(encoded,'base64url');
  const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  decipher.setAAD(Buffer.from('squirrel-maintenance-v1/'+context));
  decipher.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8'));
}

export type ResetConfirmation={operationId:string; digest:string; typedTenant:string; acceptLoss:true};
export function maintenanceChannel(portText=process.env.SQUIRREL_MAINTENANCE_PORT,file=process.env.SQUIRREL_MAINTENANCE_KEY_FILE) {
  if(!file && !portText) return null;
  const port=Number(portText);
  if(!file || !Number.isInteger(port) || port<1024 || port>65535) throw Error('Invalid maintenance endpoint configuration.');
  const key=maintenanceKey(file);
  return async (actor:AuthPrincipal,proof:string,confirmation?:ResetConfirmation)=>{
    const nonce=randomBytes(24).toString('hex');
    const body=sealMessage(key,'request',{nonce,at:Date.now(),tenantId:actor.tenantId,id:actor.id,sessionId:actor.sessionId,proof,confirmation});
    try {
      const response=await fetch('http://127.0.0.1:'+port+'/prepare',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),
        headers:{'content-type':'application/octet-stream'},body,
      });
      const length=Number(response.headers.get('content-length'));
      if(!response.ok || !Number.isInteger(length) || length<40 || length>16384) throw Error();
      const result=openMessage(key,'response/'+nonce,await response.text());
      if(result.error==='STALE') throw new DomainError('RESET_PREVIEW_STALE','Refresh the workspace preview.',409);
      if(result.error==='BUSY') throw new DomainError('RESET_BUSY','Review unresolved work before preparing this workspace.',409);
      if(result.error==='INVALID') throw new DomainError('RESET_GRANT_INVALID','Confirmation expired or unavailable.',409);
      if(confirmation){
        if(result.tenantId!==actor.tenantId || result.completed!==true || result.operationId!==confirmation.operationId ||
          result.digest!==confirmation.digest || !Number.isSafeInteger(result.generation) || result.generation<1) throw Error();
        return {completed:true,operationId:result.operationId,generation:result.generation};
      }
      if(result.tenantId!==actor.tenantId || !/^[a-f0-9]{64}$/.test(result.operationId) ||
        !/^[a-f0-9]{64}$/.test(result.digest) || !Number.isFinite(Date.parse(result.preparedAt)) ||
        Date.parse(result.expiresAt)!==Number(proof.split('.')[2]) || Date.parse(result.expiresAt)<=Date.now() ||
        !Number.isSafeInteger(result.records) || result.records<1) throw Error();
      return {operationId:result.operationId,digest:result.digest,records:result.records,
        preparedAt:result.preparedAt,expiresAt:result.expiresAt,canReset:result.canReset===true};
    } catch(error) {
      if(error instanceof DomainError) throw error;
      throw new DomainError('RESET_MAINTENANCE_UNAVAILABLE','Maintenance service unavailable or backup verification failed.',503);
    }
  };
}
