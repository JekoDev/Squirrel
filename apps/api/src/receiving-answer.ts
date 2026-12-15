import {DomainError} from '@squirrel/domain';
import type {ReceivingQuery} from '../../../packages/domain/src/receiving-question.ts';
import type {BrainActor,BrainReadTool,BrainLocale} from './brain-service.ts';
import type {WarehouseAccessRepository} from './warehouse-access.ts';
import {pageSize,type queuePage} from './receiving-queue.ts';

type Quality={receivingQueue:(tenant:string,sites:string[],page:number)=>Promise<ReturnType<typeof queuePage>>};
const labels={
  en:['Awaiting inspection','On hold','Rejected, still present','Awaiting putaway'],
  de:['Prüfung ausstehend','Zurückgehalten','Abgelehnt, noch vorhanden','Einlagerung ausstehend'],
};

export function receivingTool(quality:Quality,access:WarehouseAccessRepository){
  async function report(query:ReceivingQuery,actor:BrainActor){
    const ids=query.warehouseCode?[await access.visibleWarehouseIdByCode(actor,query.warehouseCode)]
      :[...await access.accessibleWarehouseIds(actor,'view')];
    return quality.receivingQueue(actor.tenantId,ids,query.page??1);
  }
  const tool:BrainReadTool={
    definition:{name:'receiving.queue',description:'Read open receiving work by stage for visible warehouses. Locations refer to the original receipt or putaway source. Counts are lines, not quantities.',
      parameters:{type:'object',additionalProperties:false,properties:{page:{type:'integer',minimum:1,maximum:999999999},warehouseCode:{type:'string',pattern:'^[A-Z0-9][A-Z0-9._/-]{0,31}$'}}}},
    keywords:['receiving queue','offene wareneingänge'],permission:'stock.read',
    execute:(args,actor)=>report(args as ReceivingQuery,actor),
  };
  async function answer(query:ReceivingQuery,actor:BrainActor,locale:BrainLocale){
    const de=locale==='de';
    const lines=[query.warehouseCode??(de?'Alle sichtbaren Lager':'All visible warehouses'),
      de?'Positionen je Schritt · Lager / Eingangs- oder Quellplatz / SKU / Charge / offene Menge'
        :'Lines per stage · warehouse / receipt or source location / SKU / lot / outstanding quantity'];
    const groups=await report(query,actor);
    const page=query.page??1;
    const pages=Math.max(1,...groups.map(g=>Math.ceil(g.count/pageSize)));
    lines.push((de?'Seite ':'Page ')+page+' / '+pages);
    for(const [i,group] of groups.entries()){
      lines.push(labels[locale][i]+' · '+group.count);
      for(const item of group.items)lines.push([item.warehouse,item.location,item.sku,item.lot,item.quantity].join(' / '));
    }
    if(page!==pages){
      const code=query.warehouseCode;
      const command=de?'Offene Wareneingänge'+(code?' Lager '+code:'')+' Seite '
        :'Receiving queue'+(code?' warehouse '+code:'')+' page ';
      lines.push(command+(page>pages?pages:page+1));
    }
    return lines.join('\n');
  }
  return {tool,answer};
}
