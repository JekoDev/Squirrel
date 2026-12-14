export type HelpTopic={
  id:string; topic:string; instruction:string; audience:string; keywords:string[]; allowed:boolean;
};

function normalize(text:string) {
  return text.toLowerCase().replaceAll('ä','ae').replaceAll('ö','oe').replaceAll('ü','ue').replaceAll('ß','ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
}

const stop=new Set('how can i do where is the a an to my what wie wo kann ich ein eine einen den das der die man ist wird bei im in finde'.split(' '));

export function searchGuides(guides:HelpTopic[],query:string) {
  const words=[...new Set(normalize(query).split(' ').filter(term=>term && !stop.has(term)))];
  if (!words.length) return guides;
  return guides.map(guide=>{
    const title=normalize(guide.topic);
    const keywords=normalize(guide.keywords.join(' '));
    const text=normalize(guide.instruction);
    const score=words.reduce((total,word)=>total+(title.includes(word)?6:keywords.includes(word)?4:text.includes(word)?1:0),0);
    return {guide,score};
  }).filter(hit=>hit.score>0).sort((a,b)=>b.score-a.score).map(hit=>hit.guide);
}
