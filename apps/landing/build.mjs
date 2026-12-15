import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises';
import { metadata, sitemap } from './metadata.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'vite';

const here = fileURLToPath(new URL('.',import.meta.url));
const out = join(here,'dist');
const repo = 'https://github.com/JekoDev/Squirrel';
await mkdir(out,{recursive:true});
await copyFile(join(here,'../../LICENSE'),join(out,'LICENSE.txt'));
const webRequire = createRequire(join(here,'../web/package.json'));
const notices = [];
for (const name of ['react','react-dom','scheduler']) {
  const resolveFrom = name === 'scheduler' ? createRequire(webRequire.resolve('react-dom')) : webRequire;
  const manifest = resolveFrom.resolve(name+'/package.json');
  const {version} = JSON.parse(await readFile(manifest,'utf8'));
  notices.push(name+' '+version+'\n'+await readFile(join(manifest,'../LICENSE'),'utf8'));
}
await writeFile(join(out,'THIRD-PARTY-NOTICES.txt'),notices.join('\n\n'));
await build({
  configFile:false, root:join(here,'../web/demo'), base:'./', publicDir:false,
  build:{outDir:join(out,'demo'),emptyOutDir:true,modulePreload:false,cssCodeSplit:false,rollupOptions:{output:{format:'iife'}}},
  // The downloaded site should also work when opened from the file system.
  plugins:[{name:'offline-demo',transformIndexHtml(html){
    return html.replace('type="module" crossorigin','defer').replace('rel="stylesheet" crossorigin','rel="stylesheet"');
  }}],
});
const demoTemplate=await readFile(join(out,'demo/index.html'),'utf8');
await writeFile(join(out,'sitemap.xml'),sitemap());
for (const file of ['style.css','sky.js','demos.js','squirrel-en.jpg','squirrel-de.jpg',
  '../web/public/squirrel-logo-hex-512.png','../web/public/squirrel-logo-circle-128.png',
  '../web/public/squirrel-logo-hex-64.png','../../docs/screenshots/overview.png',
  ...['brain-product','local-stock','workflow-editor'].map(n=>'../../docs/screenshots/'+n+'.png'),
  ...['brain-product','find-stock','stock-review'].map(n=>'../../docs/recordings/'+n+'.mp4')]) {
  await copyFile(join(here,file),join(out,file.split('/').pop()));
}

const github = '<svg aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.7-1.3-1.7-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.9 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6a4.7 4.7 0 0 1 1.3-3.2c-.1-.3-.6-1.5.1-3.2 0 0 1-.3 3.3 1.2a11 11 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.7.2 2.9.1 3.2a4.7 4.7 0 0 1 1.3 3.2c0 4.7-2.9 5.7-5.6 6 .5.4.9 1.1.9 2.2v3.2c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z"/></svg>';
const brand = '<a class="brand" href="#top"><img width="42" height="42" src="squirrel-logo-circle-128.png" alt="">Squirrel</a>';
for (const lang of ['en','de']) {
  const de = lang==='de';
  const demoTitle=de?'Squirrel Live-Demo · Lagerverwaltung ausprobieren':'Squirrel live demo · Try warehouse management';
  const demoCopy=de?'Teste Wareneingang, Umlagerungen und Aufträge mit lokalen Beispieldaten. Ohne Anmeldung. KI und externe Aktionen sind deaktiviert.':
    'Try receiving, transfers and orders with local sample stock. No login required. AI and external actions are disabled.';
  if(!demoTemplate.includes('<!--demo-metadata-->')) throw Error('Missing demo metadata placeholder');
  await writeFile(join(out,'demo',de?'de.html':'index.html'),demoTemplate.replace('lang="en"','lang="'+lang+'"')
    .replace('<!--demo-metadata-->',metadata(lang,demoTitle,demoCopy,true)));
  const t = (en,german)=>de?german:en;
  const title = t('Warehouse management on your own server','Lagerverwaltung auf deinem Server');
  const description = t('Track stock across locations, automate approvals and ask Squirrel Brain for help. Run everything on your own server, with or without AI.',
    'Verfolge Bestände an jedem Standort, automatisiere Freigaben und frag Squirrel Brain um Rat. Alles läuft auf deinem Server, mit oder ohne KI.');
  const demos = [
    ['brain-product','brain-product','Squirrel Brain','25',t('Ask how to add a user. Then watch a local model draft a new product for you to review.','Frag nach der Benutzerverwaltung. Dann bereitet ein lokales Modell einen Artikel vor, den du vor dem Speichern prüfst.')],
    ['find-stock','local-stock',t('Stock lookup','Bestandssuche'),'8',t('Look up a planter across two locations. Of the 45 in stock, 3 are reserved and 42 are ready to ship.','Suche einen Pflanztopf an zwei Standorten. Von 45 Stück sind 3 reserviert und 42 versandbereit.')],
    ['stock-review','workflow-editor',t('Approvals','Freigaben'),'12',t('A stock count comes up one short. Follow the workflow as it pauses for a human decision.','Bei der Inventur fehlt ein Stück. Im Node-Editor siehst du, wie der Ablauf auf eine Freigabe wartet.')]
  ];
  const faq = [
    [t('Do I need AI?','Brauche ich KI?'),t('No. Stock, orders, approvals and the searchable help work without a model. Connect a local model for product drafts without paying per request.','Nein. Bestand, Bestellungen, Freigaben und die durchsuchbare Hilfe funktionieren ohne Modell. Mit einem lokalen Modell erstellst du Artikelentwürfe ohne API-Kosten pro Anfrage.')],
    [t('What if the connection drops?','Was passiert bei einem Verbindungsabbruch?'),t('A prepared device queues supported tasks offline. Reconnect to sync changes and check conflicts before continuing.','Auf einem vorbereiteten Gerät landen unterstützte Vorgänge in einer Warteschlange. Sobald du wieder online bist, kannst du Änderungen abgleichen und Konflikte prüfen.')],
    [t('Who can edit stock?','Wer kann Bestände ändern?'),t('Assign access per warehouse. A teammate can edit stock at one site and only view it at another.','Du vergibst Rechte pro Lager. So kann jemand an einem Standort Bestände ändern und an einem anderen nur einsehen.')],
    [t('Can I try Squirrel today?','Kann ich Squirrel bereits ausprobieren?'),t('Receive stock, move it between bins or reserve it for a customer. Switch between operator and admin to try the product archive. Each tab has its own sample data. AI and external actions are disabled. The source is available on GitHub under the MIT license.','Nimm Ware an, lagere sie um oder reserviere sie für einen Kunden. Wechsle zwischen Mitarbeiter und Admin, um das Artikelarchiv auszuprobieren. Jeder Tab hat eigene Testdaten. KI und externe Aktionen sind deaktiviert. Den Quellcode findest du unter der MIT-Lizenz auf GitHub.')]
  ];
  await writeFile(join(out,de?'de.html':'index.html'),`<!doctype html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${metadata(lang,'Squirrel · '+title,description)}
<link rel="stylesheet" href="style.css">
<script defer src="sky.js"></script><script defer src="demos.js"></script></head>
<body id="top"><div class="sky" aria-hidden="true"><canvas></canvas><i></i></div>
<header>${brand}<nav><a href="#overview">${t('Overview','Überblick')}</a><a href="#demo">${t('Demos','Demos')}</a><a href="#faq">FAQ</a></nav>
<div class="tools"><a class="lang" lang="${t('de','en')}" href="${t('de.html','index.html')}">${t('DE','EN')}</a>
<a class="git" href="${repo}">${github} GitHub ↗</a></div></header>
<main><section class="intro">
<div class="eyebrow"><b></b>${t('Public preview','Öffentliche Vorschau')} · Squirrel 1.0</div>
<h1>${t('Your warehouse.','Dein Lager.')}<br><em>${t('Your rules.','Deine Regeln.')}</em></h1>
<p>${description}</p>
<div class="actions"><a class="primary live" href="demo/${de?'de.html':''}">${t('Live demo','Live-Demo')} →</a>
<a class="secondary" href="#demo"><svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M4 2v16l13-8z"/></svg>${t('Watch videos','Videos ansehen')}</a>
<a class="secondary" href="${repo}">${github}${t('View on GitHub','Auf GitHub')}</a></div>
</section>
<figure id="overview"><img src="overview.png" fetchpriority="high" alt="${t('Squirrel dashboard with stock, orders and recent movements','Squirrel mit Beständen, Bestellungen und letzten Bewegungen')}"></figure>
<section id="demo"><small>${t('Warehouse management with Squirrel','Lagerverwaltung mit Squirrel')}</small>
<h2>${t('One shift in three clips.','Eine Schicht in drei Clips.')}</h2>
<div class="showcase"><div class="choices">${demos.map(([file,poster,name,time,text],i)=>`
<a href="${file}.mp4" data-poster="${poster}.png" ${i===0?'aria-current="true"':''}><strong>${name}</strong><span>${time} s</span><p>${text}</p></a>`).join('')}</div>
<video controls playsinline preload="none" poster="brain-product.png" src="brain-product.mp4" aria-label="Squirrel Brain"></video></div>
</section>
<section id="faq"><h2>${t('Good to know.','Gut zu wissen.')}</h2>
<div>${faq.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></section>
<section id="support" aria-labelledby="support-title">
<div><small>${t('Support Squirrel','Squirrel unterstützen')}</small>
<h2 id="support-title">${t('Buy Squirrel a Coffee','Spendier Squirrel einen Kaffee')}</h2>
<p>${t('Squirrel is free to use. If it saves you a few trips across the warehouse, a coffee is always welcome. A GitHub star or a good idea helps too.',
  'Squirrel ist kostenlos. Wenn dir Squirrel ein paar Wege durchs Lager spart, freuen wir uns über einen Kaffee. Auch ein Stern auf GitHub oder eine gute Idee hilft uns weiter.')}</p></div>
<div class="coffee">
<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h18v6a9 9 0 0 1-18 0zM22 13h3a4 4 0 0 1 0 8h-3M3 28h23M9 8c3-2-2-3 1-6m5 6c3-2-2-3 1-6"/></svg>
<a href="https://buymeacoffee.com/leafypaw" rel="noreferrer">${t('Buy me a coffee','Kaffee spendieren')} ↗</a>
<span>${t('Always optional','Ganz freiwillig')}</span></div>
</section>
</main><footer>${brand}<span>© LeafyPaw</span><a href="LICENSE.txt">${t('MIT License','MIT-Lizenz')}</a><a href="${repo}">GitHub ↗</a></footer>
</body></html>`);
}
