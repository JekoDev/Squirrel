import {createHash,randomBytes} from 'node:crypto';
import type {AuthTransaction} from '@squirrel/db';
import {DomainError} from '@squirrel/domain';
import type {AuthPrincipal} from './auth.ts';

export type ResetPreview = {
  tenantId:string;
  status:'preview_only'|'schema_review_required';
  counts:{name:string;records:number;outstanding:number|null}[];
  canReset:false;
};
const hash = (values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const lifetime=5*60_000;
export const resetProofPattern='^[a-f0-9]{64}\\.[a-f0-9]{64}\\.[0-9]{13}$';

function scope(actor:AuthPrincipal,generation:number) {
  if(actor.role!=='admin' || !Number.isSafeInteger(generation) || generation<0)
    throw new DomainError('RESET_UNAVAILABLE','Workspace reset unavailable.',403);
  return [actor.tenantId,actor.id,actor.sessionId,generation];
}

export function previewId(actor:AuthPrincipal,generation:number,name:string,view:ResetPreview) {
  if(view.tenantId!==actor.tenantId || view.status!=='preview_only') return null;
  const counts=view.counts.map(row=>[row.name,row.records,row.outstanding] as const)
    .sort(([a],[b])=>a<b?-1:a>b?1:0);
  return hash(['preview-v1',...scope(actor,generation),name,counts]);
}

// Reauthentication can change these three counters itself. The full archive digest
// still covers every row, including authentication and delivery records.
export function preparationScope(actor:AuthPrincipal,generation:number,name:string,view:ResetPreview) {
  const internal=new Set(['login_rate_limits','audit_log','event_outbox']);
  return previewId(actor,generation,name,{...view,counts:view.counts.filter(c=>!internal.has(c.name))});
}

export function resetDigest(actor:AuthPrincipal,generation:number,proof:string) {
  return hash(['reset-v1',...scope(actor,generation),proof]);
}

export async function issueResetGrant(tx:AuthTransaction,actor:AuthPrincipal,generation:number,preview:string) {
  const sessions=await tx.activeSessions(actor.id,new Date().toISOString(),true);
  const session=sessions.find(row=>row.id===actor.sessionId);
  const now=Date.now();
  const expires=Math.min(now+lifetime,Date.parse(session?.expiresAt??''));
  if(!Number.isFinite(expires) || expires<=now)
    throw new DomainError('SESSION_EXPIRED','Sign in again.',401);
  const proof=randomBytes(32).toString('hex')+'.'+preview+'.'+expires;
  const digest=resetDigest(actor,generation,proof);
  if(!await tx.setResetGrant(actor.id,actor.sessionId,digest,new Date(now).toISOString()))
    throw new DomainError('SESSION_EXPIRED','Sign in again.',401);
  await tx.recordAudit({actorId:actor.id,action:'workspace.reset_identity_confirmed',
    resourceType:'workspace',resourceId:actor.tenantId,occurredAt:new Date(now).toISOString()});
  return {proof,expiresAt:new Date(expires).toISOString(),canReset:false as const};
}

// A cancellation and a future maintenance handoff must compete for the same single use.
// The caller owns the transaction. No route here executes a reset.
export async function consumeResetGrant(tx:AuthTransaction,actor:AuthPrincipal,proof:string) {
  if(!new RegExp(resetProofPattern).test(proof)) return false;
  const current=await tx.findUserById(actor.id);
  if(!current?.active || current.role!=='admin' || actor.role!=='admin') return false;
  const generation=await tx.resetGeneration();
  const digest=resetDigest(actor,generation,proof);
  const expires=Number(proof.split('.')[2]);
  // Re-evaluate the clock after waiting for concurrent session updates.
  const sessions=await tx.activeSessions(actor.id,new Date().toISOString(),true);
  if(!sessions.some(row=>row.id===actor.sessionId)) return false;
  const now=Date.now();
  if(expires<=now || expires>now+lifetime) return false;
  return await tx.takeResetGrant(actor.id,actor.sessionId,digest,new Date(now).toISOString());
}
