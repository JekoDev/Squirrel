import {useId,useState} from 'react';
import {productNameKey} from '../../../packages/domain/src/product-name.ts';
import type {CatalogProduct} from './api.ts';

type Item=Pick<CatalogProduct,'id'|'sku'|'name'|'active'>;

export function indexTitles(products:Item[]){
  const names=new Map<string,Item[]>();
  for(const product of products){
    const key=productNameKey(product.name);
    const entries=names.get(key);
    if(entries)entries.push(product);
    else names.set(key,[product]);
  }
  return names;
}

export function ProductName({label,value,onChange,names,current,strict,de,name,maxLength=120,autoFocus=false}:{
  name?:string;maxLength?:number;autoFocus?:boolean;
  label:string;value:string;onChange:(name:string)=>void;names:ReturnType<typeof indexTitles>;
  current?:Item;strict:boolean;de:boolean;
}){
  const id=useId();
  const [open,setOpen]=useState(false);
  const [cursor,setCursor]=useState(-1);
  const key=productNameKey(value);
  const duplicates=names.get(key)?.filter(item=>item.id!==current?.id)??[];
  const changed=!current||key!==productNameKey(current.name);
  const blocked=strict && changed && duplicates.length>0;
  const describe=(item:Item)=>item.sku+(item.active?'':de?' (archiviert)':' (archived)');
  const warning=duplicates.length
    ? (de?'Name bereits vergeben bei ':'Name already used by ')+duplicates.slice(0,3).map(describe).join(', ')
      +(duplicates.length>3?' +'+(duplicates.length-3):'')+'.'
      +(blocked?(de?' Bitte wähle einen anderen Namen.':' Choose a different name.'):'')
    :'';
  const options:Item[]=[];
  if(open&&key){
    for(const [name,items] of names){
      if(name===key||!name.includes(key))continue;
      const item=items.find(entry=>entry.active && entry.id!==current?.id);
      if(item)options.push(item);
      if(options.length===5)break;
    }
  }
  const close=()=>{setCursor(-1);setOpen(false);};
  function choose(item:Item){onChange(item.name);close();}
  return <label className="product-title-field">
    <span id={id}>{label}</span>
    <input required name={name} maxLength={maxLength} autoFocus={autoFocus} value={value} autoComplete="off" role="combobox"
      aria-autocomplete="list" aria-labelledby={id} aria-expanded={options.length>0}
      aria-controls={options.length?id+'-list':undefined}
      aria-activedescendant={options[cursor]?id+'-'+cursor:undefined}
      aria-describedby={warning?id+'-warning':undefined} aria-invalid={blocked}
      ref={field=>{field?.setCustomValidity(blocked?warning:'');}}
      onBlur={close}
      onChange={event=>{setCursor(-1);setOpen(true);onChange(event.target.value);}}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing)return;
        if(event.key==='Escape' && open){event.preventDefault();close();}
        if(event.key==='ArrowDown'||event.key==='ArrowUp'){
          event.preventDefault();
          setOpen(true);
          setCursor(event.key==='ArrowDown'?Math.min(cursor+1,Math.max(0,options.length-1)):Math.max(-1,cursor-1));
        }
        if(event.key==='Enter'&&options[cursor]){event.preventDefault();choose(options[cursor]!);}
      }}/>
    {options.length>0&&<span className="product-title-options" id={id+'-list'} role="listbox" aria-labelledby={id}>
      {options.map((item,index)=><span key={item.id} id={id+'-'+index} role="option" aria-selected={cursor===index}
        onMouseDown={event=>event.preventDefault()} onClick={event=>{event.preventDefault();choose(item);}}>
        <strong>{item.name}</strong><small>{describe(item)}</small>
      </span>)}
    </span>}
    {warning&&<small id={id+'-warning'} className="product-title-warning" role="status">{warning}</small>}
  </label>;
}
