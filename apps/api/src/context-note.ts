import {DomainError} from '@squirrel/domain';

export type NoteUpdate={target:'product'|'lot'|'location';id:string;version:number;text:string};
export type Note={text:string;version:number;updatedAt:string;author:string};
export function noteTable(target:NoteUpdate['target']){
  switch(target){
    case 'product':return 'products';
    case 'lot':return 'lots';
    case 'location':return 'locations';
    default:throw new DomainError('INVALID_NOTE_TARGET','Unknown note target.',400);
  }
}
export function readNote(value:unknown):Note|undefined {
  return value==null?undefined:JSON.parse(String(value));
}
export function changeNote(current:Record<string,unknown>|undefined,input:NoteUpdate,author:string){
  if(!current) throw new DomainError('NOTE_TARGET_NOT_FOUND','Note target not found.',404);
  const previous=readNote(current.context_note);
  if((previous?.version??0)!==input.version) throw new DomainError('CATALOG_VERSION_CONFLICT','Note changed. Reload before saving.',409);
  const text=input.text.trim();
  if((previous?.text??'')===text) return {changed:false,note:previous??null} as const;
  const note={text,version:input.version+1,author,updatedAt:new Date().toISOString()};
  return {changed:true,note,details:{previousVersion:input.version,version:note.version,cleared:!text}} as const;
}
