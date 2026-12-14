import assert from 'node:assert/strict';
import {withRuntime} from './benchmark-runtime.mjs';
import {OpenAICompatibleProvider} from '../packages/brain/src/index.ts';
import {suggestDraft} from '../apps/api/src/workflow-brain.ts';

const model=process.argv[2];
if (!model) throw new Error('Provide the path to a local GGUF model.');
await withRuntime(model,async({base,key})=>{
  const provider=new OpenAICompatibleProvider({baseUrl:base+'/v1',model:'squirrel-bench',apiKey:key});
  for (const [tone,body] of [
    ['friendly','Bitte überprüfe den Bestand von MOSS-001. Wir haben 12 Stück gezählt.'],
    ['formal','Wir haben 12 Stück von MOSS-001 gezählt. Schau bitte nach, ob das stimmt.'],
    ['concise','Please check the stock for MOSS-001 when you have a moment. We counted 12 units during the stock count.'],
  ]) {
    const start=performance.now();
    const text=await suggestDraft(provider,body,tone);
    console.log(JSON.stringify({tone,ms:Math.round(performance.now()-start),text}));
    assert.ok(text.includes('MOSS-001') && /\b12\b/.test(text),'Check identifier and quantity in the suggestion.');
  }
});
