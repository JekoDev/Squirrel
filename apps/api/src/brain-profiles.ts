import {createHash} from 'node:crypto';
import {providerFromEnvironment,type ProviderSetup} from '@squirrel/brain';

export const destinationId=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Choice={profile:string;model:string;providerKind:string;origin:string;destination:string};
type Entry={tenantId:string;choice:Choice;setup:ProviderSetup};

// A profile is a server-side allowlist. Browser input selects a digest, never an endpoint or a credential.
export function remoteProfiles(env:NodeJS.ProcessEnv=process.env):Entry[]{
  if(env.SQUIRREL_AI_REMOTE_ENABLED!=='true'||!env.SQUIRREL_AI_REMOTE_PROFILES)return [];
  const entries:Entry[]=[];
  const names=new Set<string>();
  try{
    const profiles:unknown=JSON.parse(env.SQUIRREL_AI_REMOTE_PROFILES);
    if(!Array.isArray(profiles))return [];
    for(const p of profiles){
      if(!p||typeof p.id!=='string'||!/^[A-Z][A-Z0-9_]{0,47}$/.test(p.id)
        ||typeof p.tenantId!=='string'||!p.tenantId.trim()||p.tenantId.length>200
        ||!['openai-compatible','ollama','anthropic'].includes(p.providerKind)
        ||typeof p.baseUrl!=='string'||!Array.isArray(p.models)||!p.models.length)return [];
      const name=JSON.stringify([p.tenantId,p.id]);
      if(names.has(name))return [];
      names.add(name);
      const url=new URL(p.baseUrl);
      if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname.startsWith('//'))return [];
      const apiKey=env['SQUIRREL_AI_PROFILE_'+p.id+'_KEY']?.trim();
      if(!apiKey)continue;
      for(const model of new Set(p.models)){
        if(typeof model!=='string'||!model.trim()||model!==model.trim()||model.length>200)return [];
        const setup=providerFromEnvironment({SQUIRREL_AI_PROVIDER:p.providerKind,SQUIRREL_AI_BASE_URL:url.href,
          SQUIRREL_AI_MODEL:model,SQUIRREL_AI_API_KEY:apiKey,SQUIRREL_AI_REMOTE_ENABLED:'true',
          SQUIRREL_AI_TIMEOUT_MS:env.SQUIRREL_AI_TIMEOUT_MS});
        if(!setup.provider?.remote)return [];
        const destination=destinationId(p.tenantId,p.id,p.providerKind,url.href,model);
        entries.push({tenantId:p.tenantId,setup,choice:{profile:p.id,model,origin:url.origin,providerKind:p.providerKind,destination}});
      }
    }
  }catch{return [];}
  return entries;
}
