export const base='https://leafy-paw.com/squirrel/';
const escape=value=>value.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const languages=['en','de'];
const address=(lang,demo)=>base+(demo?'demo/':'')+(lang==='de'?'de.html':'');

export function metadata(lang,title,description,demo=false){
  const de=lang==='de';
  const url=address(lang,demo);
  const image=base+'squirrel-'+lang+'.jpg';
  const alt=de?'Squirrel von LeafyPaw unter Nordlichtern':'Squirrel by LeafyPaw under the northern lights';
  const prefix=demo?'../':'';
  const social={
    'og:type':'website','og:site_name':'Squirrel by LeafyPaw','og:url':url,
    'og:title':title,'og:description':description,'og:locale':de?'de_DE':'en_US',
    'og:locale:alternate':de?'en_US':'de_DE','og:image':image,'og:image:secure_url':image,
    'og:image:type':'image/jpeg','og:image:width':'1200','og:image:height':'630','og:image:alt':alt,
    'twitter:card':'summary_large_image','twitter:title':title,'twitter:description':description,
    'twitter:image':image,'twitter:image:alt':alt
  };
  const schema={
    '@context':'https://schema.org','@type':'WebApplication',name:'Squirrel',
    applicationCategory:'BusinessApplication',operatingSystem:'Web',inLanguage:lang,
    description,url,image,logo:base+'squirrel-logo-hex-512.png',
    author:{'@type':'Organization',name:'LeafyPaw'}
  };
  return [
    `<title>${escape(title)}</title>`,
    `<meta name="description" content="${escape(description)}">`,
    '<meta name="theme-color" content="#06161c">',
    `<meta name="robots" content="${demo?'noindex,follow':'index,follow,max-image-preview:large'}">`,
    `<link rel="canonical" href="${url}">`,
    ...[...languages,'x-default'].map(code=>`<link rel="alternate" hreflang="${code}" href="${address(code,demo)}">`),
    `<link rel="icon" type="image/png" sizes="64x64" href="${prefix}squirrel-logo-hex-64.png">`,
    `<link rel="apple-touch-icon" sizes="512x512" href="${prefix}squirrel-logo-hex-512.png">`,
    ...Object.entries(social).map(([key,value])=>`<meta ${key.startsWith('og:')?'property':'name'}="${key}" content="${escape(value)}">`),
    ...(demo?[]:[`<script type="application/ld+json">${JSON.stringify(schema).replaceAll('<','\\u003c')}</script>`])
  ].join('\n');
}

export function sitemap(){
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${languages.map(lang=>`  <url>
    <loc>${address(lang,false)}</loc>
${[...languages,'x-default'].map(code=>`    <xhtml:link rel="alternate" hreflang="${code}" href="${address(code,false)}"/>`).join('\n')}
  </url>`).join('\n')}
</urlset>\n`;
}
