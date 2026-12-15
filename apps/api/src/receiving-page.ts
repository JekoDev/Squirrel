import {DomainError} from '@squirrel/domain';

export type ReceivingPage={offset:number;lotCode:string|null;openOnly:boolean};
const size=25;

export async function receivingPage<T>(query:Record<string,unknown>,read:(page?:ReceivingPage)=>Promise<T[]>){
  if(!Object.keys(query).length)return read();
  const {page,lotCode,openOnly}=query;
  if(Object.keys(query).some(key=>!['page','lotCode','openOnly'].includes(key)) ||
     typeof page!=='string'|| !/^[1-9][0-9]{0,7}$/.test(page) ||
     (lotCode!==undefined && (typeof lotCode!=='string'||!lotCode.trim()||lotCode.length>100||/[\x00-\x1f\x7f]/.test(lotCode))) ||
     (openOnly!==undefined && openOnly!=='true' && openOnly!=='false')){
    throw new DomainError('INVALID_RECEIVING_PAGE','Use a positive page number, optional exact lot code and openOnly flag.',400);
  }
  const rows=await read({offset:(Number(page)-1)*size,lotCode:lotCode??null,openOnly:openOnly==='true'});
  return {page:Number(page),hasMore:rows.length>size,items:rows.slice(0,size)};
}

export const receivingLimit=(page?:ReceivingPage)=>page?size+1:100;
