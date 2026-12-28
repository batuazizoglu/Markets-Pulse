// Only these public catalogue pages may be submitted. No caller-supplied code,
// selectors, cookies, headers or query strings go into an actor run.
const allowed=new Set([
  'https://www.kktcell.com/faturali','https://www.kktcell.com/faturasiz',
  'https://www.kktcell.com/gnc','https://www.kktcell.com/platinum',
  'https://www.kktcell.com/superbox-nedir',
  'https://www.lifecelldigital.com/paketler/superbox-5g-evinde'
]);

// Both functions run on the scraper, independently of this module.
async function beforeNavigation({page,request,log}){
  const dynamic=request.url==='https://www.lifecelldigital.com/paketler/superbox-5g-evinde';
  if(!dynamic&&!/^https:\/\/www\.kktcell\.com\/(?:faturali|faturasiz|gnc|platinum|superbox-nedir)$/.test(request.url))
    throw new Error('Unapproved catalogue');
  request.noRetry=true;
  const origin=dynamic?'https://www.lifecelldigital.com':'https://www.kktcell.com';
  const policyUrl=origin+'/robots.txt';
  let destination=policyUrl;
  await page.setJavaScriptEnabled(false);
  await page.setBypassServiceWorker(true);
  await page.setRequestInterception(true);
  page.on('requestfailed',req=>{
    if(destination===request.url&&req.isNavigationRequest()&&req.frame()===page.mainFrame())
      log?.warning?.('CATALOG_NAVIGATION_FAILED');
  });
  page.on('request',req=>{
    if(req.isInterceptResolutionHandled())return;
    let permit=false;
    if(req.isNavigationRequest()){
      permit=req.frame()===page.mainFrame()&&req.method()==='GET'&&req.url()===destination&&!req.redirectChain().length;
    }else if(dynamic&&destination===request.url&&['script','xhr','fetch','preflight'].includes(req.resourceType())){
      try{
        const u=new URL(req.url());
        permit=u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
          /(^|\.)(lifecelldigital|kktcell)\.com$/.test(u.hostname)&&['GET','OPTIONS','POST'].includes(req.method());
      }catch{}
    }
    (permit?req.continue():req.abort()).catch(()=>{});
  });
  // Crawlee's built-in check fetches robots on a separate, direct route.
  // Check over the same browser transport as the catalogue instead. Only
  // the two reviewed wildcard policies are supported. Fail closed on change.
  async function checkPolicy(){
    let res,body;
    try{
      res=await page.goto(policyUrl,{waitUntil:'domcontentloaded',timeout:5500});
    }catch(error){
      const transient=error?.name==='TimeoutError'||/^net::ERR_(?:CONNECTION_TIMED_OUT|TIMED_OUT|CONNECTION_RESET)\b/.test(error?.message);
      throw Error(transient?'CATALOG_POLICY_TIMEOUT':'CATALOG_POLICY_UNAVAILABLE');
    }
    if(res?.status()!==200||res.url()!==policyUrl)throw Error('CATALOG_POLICY_UNAVAILABLE');
    try{body=await res.text()}catch{throw Error('CATALOG_POLICY_UNAVAILABLE')}
    if(!body||body.length>32768)throw Error('CATALOG_POLICY_UNAVAILABLE');
    const rules=[];
    let active=false,groups=0;
    for(const raw of body.split(/\r?\n/)){
      const line=raw.split('#')[0].trim();
      if(!line)continue;
      const parts=line.match(/^([\w-]+)\s*:\s*(.*)$/);
      if(!parts)throw Error('CATALOG_POLICY_UNAVAILABLE: Policy format');
      const [,key,value]=parts;
      if(key.toLowerCase()==='user-agent'){
        active=value==='*';
        if(active)groups++;
      }else if(active&&key.toLowerCase()!=='sitemap')rules.push(key.toLowerCase()+':'+value);
    }
    const approved=dynamic?['allow:/','disallow:/admin','disallow:/nimbus-api','disallow:/api']:
      ['allow:/','disallow:/hesabim/','disallow:/Account/'];
    if(groups!==1||JSON.stringify(rules)!==JSON.stringify(approved))throw Error('CATALOG_POLICY_UNAVAILABLE: Policy changed');
  }
  // Share the verdict, including one bounded recovery for a transient network
  // failure. Prefer an already waiting page. Never retry a denial or bad policy.
  const policies=beforeNavigation.policies??=new Map();
  let gate=policies.get(origin);
  if(!gate){
    gate={};
    policies.set(origin,gate);
    gate.ready=checkPolicy().catch(error=>{
      if(error.message!=='CATALOG_POLICY_TIMEOUT')throw error;
      log?.warning?.('CATALOG_POLICY_TIMEOUT');
      return (gate.standby??checkPolicy)();
    }).finally(()=>{gate.standby=null});
  }else if(gate.standby===undefined)gate.standby=checkPolicy;
  await gate.ready;
  destination=request.url;
  if(dynamic)await page.setJavaScriptEnabled(true);
}

async function pageFunction({page,request,response}){
  const url=request.url;
  const status=typeof response?.status==='function'?response.status():response?.statusCode??response?.status;
  if(status!==200||page.url()!==url||(request.loadedUrl&&request.loadedUrl!==url))throw new Error('CATALOG_NAVIGATION_FAILED: Unverified catalogue response');
  let result;
  if(url==='https://www.lifecelldigital.com/paketler/superbox-5g-evinde'){
    try{
      await page.waitForFunction(()=>[...document.querySelectorAll('.package-card,[data-package-card],.package-row,.tariff-card,.home-internet-card')]
        .filter(el=>/\d\s*Mbps/i.test(el.innerText)&&/\d\s*TL/i.test(el.innerText)&&/\d\s*Ay/i.test(el.innerText)).length>=4,
        {timeout:12000});
    }catch(error){
      if(error?.name==='TimeoutError')throw Error('CATALOG_RENDER_TIMEOUT');
      throw error;
    }
    const variants=await page.evaluate(()=>{
      const clean=el=>(el?.innerText||'').replace(/\s+/g,' ').trim();
      const selector='.package-card,[data-package-card],.package-row,.tariff-card,.home-internet-card';
      const cards=[...document.querySelectorAll(selector)].filter(el=>
        !el.querySelector(selector)&&!el.closest('nav,aside,footer,details,form,[hidden],[aria-hidden="true"],.faq,.ant-collapse'));
      if(cards.length<4||cards.length>100)throw new Error('Unexpected Superbox tier count');
      return cards.map(card=>{
        const heading=clean(card.querySelector('.package-title,.card-title,h2,h3,h4'))||
          (clean(card).match(/^Superbox 5G Evinde\b/i)?.[0]||clean(document.querySelector('h1')));
        const card_text=clean(card);
        if(!/^Superbox 5G Evinde$/i.test(heading)||card_text.length>1800||
          card.querySelector('form,input,select,textarea,[aria-busy="true"],button.speed-button')||
          !/\d\s*Mbps/i.test(card_text)||!/\d\s*TL/i.test(card_text)||!/\d\s*Ay/i.test(card_text))
          throw new Error('Invalid Superbox card');
        return {heading,option_text:'',card_text};
      });
    });
    result={variants};
  }else{
    const category=url.match(/^https:\/\/www\.kktcell\.com\/(faturali|faturasiz|gnc|platinum|superbox-nedir)$/)?.[1];
    if(!category)throw new Error('Unapproved catalogue');
    const html=await page.evaluate(category=>{
      // Reconstruct minimal anchors from text, never pass through page markup.
      const text=el=>{
        const copy=el.cloneNode(true);
        copy.querySelectorAll('script,style,noscript,svg,img,iframe,form,input,button,select,textarea,template,del,s,.old-price').forEach(x=>x.remove());
        if(copy.querySelector('.pk-card-price.active-price'))copy.querySelectorAll('.pk-card-price:not(.active-price)').forEach(x=>x.remove());
        copy.querySelectorAll('*').forEach(x=>{x.before(' ');x.after(' ')});
        return copy.textContent.replace(/\s+/g,' ').trim();
      };
      const anchors=[];
      const hub=category==='superbox-nedir';
      for(const el of document.querySelectorAll(hub?'a.c-home-superbox-pack':'a.pk-item-card[href]')){
        const anchor=document.createElement('a');
        if(hub){
          const link=new URL(el.href);
          const ids=link.searchParams.getAll('priceId');
          if(link.origin!=='https://online.lifecelldigital.com'||link.username||link.password||
            link.pathname!=='/ev-interneti-basvurusu'||ids.length!==1||!/^\d{1,15}$/.test(ids[0]))throw new Error('Invalid Superbox link');
          anchor.href=link.origin+link.pathname+'?priceId='+ids[0];
          anchor.className='c-home-superbox-pack';
          const add=(parent,tag,cls,selector)=>{
            const node=document.createElement(tag);
            if(cls)node.className=cls;
            if(selector){
              const fields=el.querySelectorAll(selector);
              if(fields.length!==1)throw new Error('Ambiguous Superbox card');
              node.textContent=text(fields[0]);
              if(!node.textContent||node.textContent.length>240)throw new Error('Invalid Superbox field');
            }
            parent.append(node);
            return node;
          };
          add(anchor,'div','c-h-pack-title','.c-h-pack-title');
          add(anchor,'div','c-h-pack-benefits','.c-h-pack-benefits');
          const price=add(anchor,'span','active-price');
          add(price,'span','','.active-price > span');
          add(price,'sup','','.active-price > sup');
        }else{
          const href=el.getAttribute('href').replace(/^https:\/\/(?:www\.)?kktcell\.com(?=\/)/i,'');
          if(!href.startsWith('/paketler/'+category+'/')||!/^\/paketler\/[a-z]+\/[a-z0-9_-]+$/i.test(href))continue;
          anchor.setAttribute('href',href);
          anchor.textContent=text(el);
          if(anchor.textContent.length>1200)throw new Error('Oversized catalogue card');
        }
        anchors.push(anchor.outerHTML);
        if(anchors.length>250)throw new Error('Oversized catalogue');
      }
      if(!anchors.length)throw new Error('No catalogue cards');
      return anchors.join('\n');
    },category);
    result={html};
  }
  if(page.url()!==url)throw new Error('CATALOG_NAVIGATION_FAILED: Catalogue URL changed');
  return {url,observed_at:new Date().toISOString(),...result};
}

export function catalogActorInput(urls){
  if(!Array.isArray(urls)||!urls.length||urls.length>allowed.size||
    new Set(urls).size!==urls.length||[...urls].some(url=>!allowed.has(url)))throw new Error('Invalid catalogue URLs');
  return {
    startUrls:urls.map(url=>({url})),linkSelector:'',clickableElementsSelector:'',
    maxPagesPerCrawl:urls.length,maxResultsPerCrawl:urls.length,maxRequestRetries:0,maxConcurrency:3,
    maxScrollHeightPixels:0,waitUntil:['domcontentloaded'],pageLoadTimeoutSecs:11,pageFunctionTimeoutSecs:18,
    downloadMedia:false,downloadCss:false,ignoreSslErrors:false,ignoreCorsAndCsp:false,
    respectRobotsTxtFile:false,debugLog:false,browserLog:false,
    proxyRotation:'RECOMMENDED',
    proxyConfiguration:{useApifyProxy:true,apifyProxyGroups:['RESIDENTIAL'],apifyProxyCountry:'TR'},
    preNavigationHooks:'['+beforeNavigation.toString()+']',pageFunction:pageFunction.toString()
  };
}
