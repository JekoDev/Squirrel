import {workflowEventPreset} from '@squirrel/domain';
import {Fragment,useState} from 'react';
import type {WorkflowDefinition,WorkflowPlan,WorkflowStep} from '@squirrel/domain';
import type {MessageKey} from './i18n';

type Props={
  definition:WorkflowDefinition;
  plan:WorkflowPlan|null;
  t:(key:MessageKey)=>string;
  insert:(kind:WorkflowStep['kind'],index:number)=>void;
  move:(from:number,to:number)=>void;
};

const icons={
  trigger:'M13 2 4 14h7l-1 8 10-13h-8z',
  condition:'M12 2 22 12 12 22 2 12z M9 12h6',
  approval:'M12 2 4 5v6c0 5 4 9 8 11 4-2 8-6 8-11V5z M8 12l3 3 5-6',
  brain_rewrite:'M12 3v18M12 6C8 0 2 7 5 10 0 13 5 20 8 18 9 22 12 21 12 18M12 6C16 0 22 7 19 10 24 13 19 20 16 18 15 22 12 21 12 18M5 10l3 2M19 10l-3 2',
  email_send:'M3 3l18 9-18 9 4-9z M7 12h14',
  email_draft:'M3 5h18v14H3z M3 5l9 8 9-8',
  notification:'M5 10a7 7 0 0 1 14 0v5l2 2H3l2-2z M10 20h4',
};
function symbol(kind:keyof typeof icons) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={icons[kind]}/></svg>;
}

export function WorkflowGraph({definition,plan,t,insert,move}:Props) {
  const {trigger,steps}=definition;
  const [slot,setSlot]=useState<number|null>(null);
  const [drag,setDrag]=useState<number|null>(null);
  const [target,setTarget]=useState<number|null>(null);
  const preset=workflowEventPreset(trigger);
  const describe='eventType' in trigger?trigger.eventType:trigger.type==='interval'?trigger.everyMinutes+' min':trigger.expression;
  const focus=(id:string)=>document.getElementById(id)?.querySelector<HTMLElement>('input,select')?.focus();
  const reset=()=>{setDrag(null);setTarget(null);};
  return <div className="flow-map" role="group" aria-label={t('flowMap')}>
    <p>{t('flowHelp')}</p>
    <div className="flow-track">
      <button type="button" className="flow-node" data-kind="trigger" onClick={()=>focus('workflow-trigger')}>
        <strong>{symbol('trigger')}{t('workflowTrigger')}</strong><span title={describe}>{preset?t(preset.label):describe}</span>
      </button>
      {Array.from({length:steps.length+1},(_,i)=>{
        const step=steps[i];
        const state=plan?.steps.find(item=>item.stepId===step?.id)?.status;
        const label=step?.kind==='brain_rewrite'?t('flowBrain'):step?.kind==='email_send'?t('flowSend'):step?.kind==='email_draft'?t('flowDraft'):step?.kind==='condition'?t('workflowCondition'):step?.kind==='approval'?t('workflowApproval'):t('workflowNotification');
        const detail=step?.kind==='brain_rewrite'?t(step.tone==='formal'?'flowFormal':step.tone==='friendly'?'flowFriendly':'flowConcise'):step?.kind==='email_send'?t('flowConfirmRequired'):step?.kind==='email_draft'?step.subject:step?.kind==='condition'?step.field:step?.kind==='approval'?step.message:step?.title;
        return <Fragment key={i}>
          <div className="flow-edge" data-target={target===i}
            onDragOver={event=>{if(drag!==null){event.preventDefault();setTarget(i);}}}
            onDrop={event=>{
              event.preventDefault();
              if (drag!==null) move(drag,i>drag?i-1:i);
              reset();
            }}>
            <button type="button" aria-label={t('flowInsert')+' '+(i+1)} aria-expanded={slot===i}
              disabled={steps.length>=20} onClick={()=>setSlot(slot===i?null:i)}>+</button>
          </div>
          {step && <button type="button" className="flow-node" data-kind={step.kind}
            draggable onDragStart={event=>{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',String(i));setSlot(null);setDrag(i);}}
            onDragEnd={reset} onClick={()=>focus('workflow-step-'+i)}>
            <strong>{symbol(step.kind)}{i+1} · {label}</strong>
            <span>{detail}</span>
            {state && <small>{t(state==='completed'?'flowDone':state==='waiting_approval'?'flowWaiting':state==='approved'?'flowApproved':state==='rejected'?'flowRejected':'flowSkipped')}</small>}
          </button>}
        </Fragment>;
      })}
    </div>
    {slot!==null && slot<=steps.length && steps.length<20 && <div className="flow-picker">
      <strong>{t('flowInsert')} {slot+1}</strong>
      {(['condition','approval','notification','email_draft','brain_rewrite','email_send'] as const).map(kind=><button type="button" className="small-button" key={kind} data-add={kind}
        onClick={()=>{insert(kind,slot);setSlot(null);requestAnimationFrame(()=>focus('workflow-step-'+slot));}}>
        {t(kind==='brain_rewrite'?'flowBrain':kind==='email_send'?'flowSend':kind==='email_draft'?'flowDraft':kind==='condition'?'workflowAddCondition':kind==='approval'?'workflowAddApproval':'workflowAddNotification')}
      </button>)}
      <button type="button" className="small-button" onClick={()=>setSlot(null)}>{t('flowClose')}</button>
    </div>}
  </div>;
}
