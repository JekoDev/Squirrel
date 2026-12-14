import {DomainError} from '@squirrel/domain';
import type {WorkflowRuntimeRepository} from './workflow-runtime-repository.ts';

export type MailRequest = {tenantId:string; idempotencyKey:string; recipient:string; subject:string; message:string};
export type MailRelay = {
  allows:(tenantId:string,recipient:string)=>boolean;
  submit:(request:MailRequest)=>Promise<void>;
};

export function configuredMailRelay(env:NodeJS.ProcessEnv=process.env, transport:typeof fetch=fetch):MailRelay|undefined {
  const {SQUIRREL_MAIL_RELAY_URL:url,SQUIRREL_MAIL_RELAY_TOKEN:token,SQUIRREL_MAIL_TENANT:tenant,
    SQUIRREL_MAIL_RECIPIENTS:addresses}=env;
  if (!url || !token || !tenant || !addresses) return;
  const endpoint=new URL(url);
  if (endpoint.protocol!=='https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('Mail relay requires an HTTPS URL without credentials, query or fragment.');
  }
  const recipients=new Set(addresses.split(',').map(value=>value.trim()).filter(Boolean));
  const allows=(id:string,address:string)=>id===tenant && recipients.has(address);
  return {
    allows,
    async submit(request) {
      if (!allows(request.tenantId,request.recipient)) throw new Error('Recipient unavailable');
      const response=await transport(endpoint,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
        headers:{'content-type':'application/json',authorization:'Bearer '+token,'idempotency-key':request.idempotencyKey},
        body:JSON.stringify(request),
      });
      await response.body?.cancel();
      if (response.status!==202) throw new Error('No acceptance receipt');
    },
  };
}

export async function decideMail(repository:WorkflowRuntimeRepository,relay:MailRelay|undefined,
  actor:{tenantId:string;id:string},id:string,actionDigest:string,decision:'send'|'reject') {
  const {tenantId}=actor;
  const draft=(await repository.listEmailDrafts(tenantId)).find(item=>item.id===id);
  if (!draft || draft.delivery!=='pending' || draft.actionDigest!==actionDigest) {
    throw new DomainError('DRAFT_CHANGED','Refresh the draft before confirming.',409);
  }
  const transition=(state:'sending'|'rejected'|'accepted'|'unknown')=>
    repository.transitionMail({tenantId,actorId:actor.id,id,actionDigest,state});
  if (decision==='reject') {
    await transition('rejected');
    return {delivery:'rejected'};
  }
  if (!relay?.allows(tenantId,draft.recipient)) {
    throw new DomainError('RELAY_UNAVAILABLE','Delivery is disabled for this tenant or recipient.',409);
  }
  // Commit before I/O. A crash or uncertain receipt must never authorize a second submit.
  await transition('sending');
  try {
    await relay.submit({tenantId,idempotencyKey:actionDigest,recipient:draft.recipient,subject:draft.subject,message:draft.message});
  } catch {
    await transition('unknown');
    return {delivery:'unknown'};
  }
  await transition('accepted');
  return {delivery:'accepted'};
}
