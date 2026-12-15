import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import puppeteer from 'puppeteer';
import {JSDOM} from 'jsdom';
import {PGlite} from '@electric-sql/pglite';
import {localChrome} from '../src/local-chrome-broker.js';
import {SCHEMA_SQL} from '../src/schema.js';
import {HOME_INTERNET_SOURCES,parseDynamicLifecellVariant,parserFor,scanHomeInternet,marketPayload,loadHomeInternetChanges,fetchSource,closeHomeInternetBrowser} from '../src/home-internet.js';

const source=slug=>HOME_INTERNET_SOURCES.find(s=>s.slug===slug);
const red=source('telsim-redbox'),hub=source('kktcell-superbox');
const readRed=html=>parserFor(red,html).products;
const card=(speed,price,quota,radio='')=>'<article class="telsim-redbox-tariff-card"><div class="telsim-redbox-tariff-top"><h3>5G RedBox '+speed+' Mbps</h3>'+
  '<div class="telsim-redbox-tariff-price"><span class="telsim-redbox-tariff-price-value">'+price+' TL</span>'+
  '<span class="telsim-redbox-tariff-price-period">/ Ay</span></div></div><ul class="telsim-redbox-tariff-features"><li>12 ay taahhüt</li></ul>'+
  '<div class="telsim-redbox-tariff-actions"><a class="telsim-redbox-button" href="/tr/lead">Başvur</a></div></article>'+
  '<details><h2>5G RedBox '+speed+' Mbps Sıkça Sorulan Sorular</h2><p>RedBox '+speed+' Mbps paketlerinde aylık '+quota+
  ' veri kullanım kotası.</p>'+(radio?'<p>'+speed+' Mbps RedBox paketlerinde kullanılan teknoloji nedir?</p><p>Kullanılan teknoloji '+radio+' teknolojisidir.</p>':'')+
  '<p>12 ay taahhüt 99 TL / Ay</p></details>';
const offers=[card(100,'1.699','600 GB'),card(200,'2.399','1 TB'),card(300,'3.599','2 TB'),card(30,'1.299','600 GB','4.5G'),card(50,'1.499','600 GB','4.5G')];
const jet=card(100,'2.399','1 TB').replaceAll('RedBox','JetBox');

test('Telsim uses the current RedBox catalog and keeps five speed tiers distinct from JetBox, FAQs and duplicates',()=>{
  assert.equal(new URL(red.url).pathname,'/tr/servisler/super-5g/5g-teknolojisi/super-5g-red-box');
  const html='<h1>Super 5G Red Box</h1>'+offers.join('')+jet;
  const rows=readRed(html+html);
  assert.deepEqual(rows.map(row=>[row.speed_down_mbps,row.price_monthly_try,row.data_limit_gb,row.technology]),[
    [100,1699,600,'5G FWA'],[200,2399,1000,'5G FWA'],[300,3599,2000,'5G FWA'],[30,1299,600,'4.5G FWA'],[50,1499,600,'4.5G FWA']
  ]);
  assert.equal(new Set(rows.map(row=>row.product_key)).size,5);
  assert.ok(rows.every(row=>row.duration_months===12&&row.brand==='Red Box'&&row.product_family==='fwa'&&row.unlimited===false));
  assert.deepEqual(readRed([...offers].reverse().join('')),[...rows].reverse());
  assert.deepEqual(readRed(jet),[]);
  assert.deepEqual(readRed(html+card(100,'1.799','600 GB')),[]);
  assert.deepEqual(readRed(offers[0].replace('1.699','')+offers[1]),[]);
  assert.deepEqual(readRed(offers[0].replace('Başvur','Satış sona erdi')),[]);
  assert.deepEqual(readRed(offers[0].replace('100 Mbps paketlerinde','50 Mbps paketlerinde')),[]);
});

test('RedBox identity migration takes a silent baseline, preserves old records and detects a real single-tier price change',async()=>{
  const db=new PGlite();
  try{
    await db.exec(SCHEMA_SQL);
    const scan=(s,products)=>scanHomeInternet(db,{sources:[s],fetcher:async()=>({ok:true,products,meta:{},http_status:200})});
    const old=[{product_key:'telsim-redbox|5g|12',name:'Red Box 5G',price_monthly_try:1000}];
    await scan({...red,revision:1},old);
    const rows=readRed(offers.join(''));
    await scan(red,rows);
    await scan(red,readRed(offers.join('').replace('1.699','1.799')));
    const changes=(await db.query('SELECT * FROM home_internet_changes')).rows;
    assert.ok(changes.every(c=>c.product_key===rows[0].product_key&&c.change_type==='field_changed'));
    assert.ok(changes.some(c=>c.field_name==='Aylık Ücret'&&c.old_value==='1699'&&c.new_value==='1799'));
    assert.deepEqual((await db.query('SELECT payload_json FROM home_internet_scans ORDER BY id LIMIT 1')).rows[0].payload_json,old);
  }finally{await db.close()}
});

test('KKTCELL keeps the price IDs for identically named 5G plans and reads Turkish thousands separators',()=>{
  assert.equal(new URL(hub.url).pathname,'/superbox-nedir');
  const tiers=[[413,50,'1.400'],[399,100,'1.700'],[400,200,'2.500'],[401,300,'3.900']];
  const html=tiers.map(([id,speed,price])=>'<a class="c-home-superbox-pack" href="https://online.lifecelldigital.com/ev-interneti-basvurusu?priceId='+id+'">'+
    '<div class="c-h-pack-title">Superbox 5G Evinde</div><div class="c-h-pack-benefits">'+speed+' Mbps 12 Ay Taahhüt</div>'+
    '<span class="active-price"><span>'+price+'</span><sup>TL/AY</sup></span></a>').join('');
  const rows=parserFor(hub,html).products;
  assert.deepEqual(parserFor(hub,html+html.replace('50 Mbps','50Mbps')).products,rows);
  assert.deepEqual(rows.map(p=>[p.product_key,p.speed_down_mbps,p.price_monthly_try,p.technology]),
    tiers.map(([id,speed,price])=>['kktcell-superbox|'+id+'|12',speed,Number(price.replace('.','')),'5G FWA']));
  assert.deepEqual(parserFor(hub,html+html.replace('1.400','1.450')).products,[]);
  for(const broken of [html.replace('priceId=413','otherId=413'),html.replace('priceId=413','priceId=413&priceId=399'),
    html.replace('50 Mbps',''),html.replace('TL/AY','TL'),html+html.replace('12 Ay','6 Ay'),html.replace('priceId=413','priceId=399')])
    assert.deepEqual(parserFor(hub,broken).products,[]);
});

function navigation(t,attempts,html='<article>Superbox 5G Evinde <button class="speed-button">100 Mbps İndirme Hızı</button> 12 Ay Taahhütlü 1.700 TL/Ay İncele</article>',init=()=>{}){
  const events=[];
  t.mock.method(puppeteer,'launch',async settings=>{
    events.push(settings.args.includes('--disable-http2')?'retry-http1':'launch');
    const browser=new EventEmitter();
    browser.close=async()=>browser.emit('disconnected');
    browser.newPage=async()=>{
      const page=new EventEmitter();
      const dom=new JSDOM(Array.isArray(html)?html.shift():html,{runScripts:'outside-only',url:'https://www.lifecelldigital.com/'});
      const {window}=dom;
      window.scrollTo=()=>{};
      Object.defineProperty(window.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
      init(window);
      const run=(fn,arg)=>window.eval('('+fn.toString()+')')(arg);
      Object.assign(page,{
        setViewport:async()=>{},setUserAgent:async()=>{},setCacheEnabled:async()=>{},setBypassServiceWorker:async()=>{},
        setRequestInterception:async()=>{},mainFrame:()=>page,keyboard:{press:async()=>{}},
        goto:async(url,settings)=>{
          events.push(settings.waitUntil);
          const step=attempts.shift();
          if(step==='http2')throw new Error('net::ERR_HTTP2_PROTOCOL_ERROR');
          if(step==='timeout'){
            browser.emit('disconnected');
            throw Object.assign(new Error('Navigation timeout'),{name:'TimeoutError'});
          }
          page.url=()=>step==='redirect'?'https://www.lifecelldigital.com/paketler':url;
          return {ok:()=>step===200||step==='redirect',status:()=>step==='redirect'?200:step,url:page.url};
        },
        waitForFunction:async(fn,settings,context)=>{events.push('ready');if(!run(fn,context))throw new Error('loading')},
        evaluate:async(fn,arg)=>run(fn,arg),
        $$eval:async(selector,fn)=>fn([...window.document.querySelectorAll(selector)]),
        close:async()=>{events.push('close');window.close()}
      });
      return page;
    };
    return browser;
  });
  t.after(closeHomeInternetBrowser);
  return events;
}

test('Lifecell retries a disconnected navigation once, waits on package controls and reads the actual 5G card',async t=>{
  const events=navigation(t,['timeout',200,200],['',lifeCard('Superbox 5G Evinde',100,'1.700'),intro]);
  const result=await fetchSource(source('lifecell-digital-superbox'));
  assert.equal(result.ok,true,result.error);
  assert.equal(result.meta.navigation_attempts,2);
  assert.deepEqual(result.products.map(p=>[p.name,p.speed_down_mbps,p.price_monthly_try,p.technology]),[['Superbox 5G Evinde',100,1700,'5G FWA']]);
  assert.deepEqual(events,['launch','domcontentloaded','close','retry-http1','domcontentloaded','ready','close','launch','domcontentloaded','ready','close']);
});
test('Lifecell fixed and Superbox cards never cross infrastructure filters',async t=>{
  const fixed=source('lifecell-digital-home'),fwa=source('lifecell-digital-superbox');
  navigation(t,[200],'<article>Standart Paket <button class="speed-button">10 Mbps İndirme Hızı</button> 12 Ay Taahhütlü 855 TL/Ay İncele</article>');
  const result=await fetchSource(fixed);
  assert.equal(result.ok,true,result.error);
  assert.deepEqual(result.products.map(p=>[p.name,p.speed_down_mbps,p.price_monthly_try,p.product_family]),[['Standart Paket',10,855,'fixed']]);
  assert.deepEqual(parseDynamicLifecellVariant(fwa,{heading:'Standart Paket',option_text:'10 Mbps',card_text:result.products[0].raw_text},true),[]);
  assert.deepEqual(parseDynamicLifecellVariant(fixed,{heading:'Superbox 5G Evinde',option_text:'200 Mbps',card_text:'Superbox 5G Evinde 12 Ay 2500 TL/Ay'}),[]);
});
test('Lifecell rejects HTTP denials and redirects away from configured pages without retries or invented packages',async t=>{
  const events=navigation(t,[403,'redirect',200],['','',intro]);
  t.mock.method(localChrome,'request',async()=>assert.fail('must not retry a refusal or a redirect'));
  for(const [slug,expected] of [['lifecell-digital-home',/HTTP 403/],['lifecell-digital-superbox',/sayfa adresi/]]){
    const res=await fetchSource(source(slug));
    assert.equal(res.ok,false);assert.deepEqual(res.products,[]);assert.match(res.error,expected);
  }
  assert.deepEqual(events,['launch','domcontentloaded','close','domcontentloaded','close','domcontentloaded','ready','close']);
});

const life=source('lifecell-digital-home'),superbox=source('lifecell-digital-superbox');
const intro='<h1>Superbox 5G</h1><h2>Superbox Nasıl Çalışır?</h2><a href="https://online.lifecelldigital.com/ev-interneti-basvurusu">Hemen Başvur</a>';
const lifeCard=(name,speed,price)=>'<article><h3>'+name+'</h3> '+speed+' Mbps 12 Ay Taahhütlü '+price+' TL/Ay</article>';
const tiers=[[50,'1.400'],[100,'1.700'],[200,'2.500'],[300,'3.900']];
const detailHtml='<h1>Superbox 5G Evinde</h1><table>'+tiers.map(([speed,price])=>'<tr><td>'+speed+' Mbps</td> <td>12 Ay</td> <td>'+price+' TL/Ay</td></tr>').join('')+'</table>'+
  '<details><summary>Sıkça Sorulan Sorular</summary>'+lifeCard('Superbox 5G Evinde',25,'50')+'</details>';

test('Lifecell uses only the unfiltered catalogue and the three official Superbox pages',()=>{
  assert.equal(life.url,'https://www.lifecelldigital.com/paketler');
  assert.equal(source('kktcell-home').url,life.url);
  assert.equal(superbox.info_url,'https://www.lifecelldigital.com/superbox-nedir');
  assert.equal(superbox.url,'https://www.lifecelldigital.com/paketler/superbox-5g-evinde');
  assert.equal(hub.url,'https://www.kktcell.com/superbox-nedir');
  assert.equal(marketPayload([],[]).metrics.sources,47);
  const legacy=[life,superbox].map(s=>({source_slug:s.slug,status:'ok',captured_at:new Date().toISOString(),
    payload_json:[{name:'Legacy'}],source_meta_json:{parser_version:'home-isp-2',source_revision:s.revision-1}}));
  const pending=marketPayload(legacy,[],legacy);
  assert.equal(pending.products.length,0);
  for(const s of [life,superbox])assert.equal(pending.sources.find(row=>row.slug===s.slug).status,'pending');
});

test('mixed Lifecell catalogue retains fixed speeds and payment terms and skips Superbox and navigation',async t=>{
  const first=lifeCard('Merkezi',10,'775');
  const prepaid='<article>Dedike WiFi 25 Mbps 1 Ay 4.965 TL 12 Ay 50.000 TL</article>';
  navigation(t,[200],first+prepaid+first+lifeCard('Superbox 5G Evinde',50,'1.400')+
    '<nav>'+lifeCard('Menü',100,'999')+'</nav>');
  const result=await fetchSource(life);
  assert.equal(result.ok,true,result.error);
  assert.deepEqual(result.products.map(p=>[p.name,p.speed_down_mbps,p.duration_months,p.total_price_try]),[
    ['Merkezi',10,12,9300],['Dedike WiFi',25,1,4965],['Dedike WiFi',25,12,50000]]);
  assert.ok(result.products.every(p=>p.product_family==='fixed'&&p.source_url===life.url));
});

test('Superbox prices come from the detail, the introduction needs neither a price nor a package link',async t=>{
  const events=navigation(t,['http2',200,200],['',detailHtml,intro]);
  const result=await fetchSource(superbox);
  assert.equal(result.ok,true,result.error);
  assert.ok(events.includes('retry-http1'));
  assert.deepEqual(result.meta.pages.map(p=>[p.url,p.ok,p.count]),[[superbox.url,true,4],[superbox.info_url,true,0]]);
  assert.deepEqual(result.products.map(p=>[p.speed_down_mbps,p.price_monthly_try]),[[50,1400],[100,1700],[200,2500],[300,3900]]);
  assert.ok(result.products.every(p=>p.source_url===superbox.url&&p.product_url===superbox.url&&p.technology==='5G FWA'));
});

test('a missing introduction or a conflicting promotional price cannot block or change valid detail prices',async t=>{
  navigation(t,[200,503,200,200],[detailHtml,'',detailHtml,intro+lifeCard('Superbox 5G Evinde',50,'1.900')]);
  for(const accessible of [false,true]){
    const result=await fetchSource(superbox);
    assert.equal(result.ok,true,result.error);
    assert.equal(result.meta.pages[1].ok,accessible);
    assert.equal(result.meta.pages[1].role,'info');
    assert.equal(result.products.length,4);
    assert.equal(result.products[0].price_monthly_try,1400);
  }
});

test('bad detail, mixed offers and conflicting prices never fall back to promotional content or local Chrome',async t=>{
  const cases=[
    [503,''],[200,'Paket bilgileri yükleniyor...'],[200,lifeCard('Standart Paket',50,'1.400')],
    [200,detailHtml.replace('1.400 TL/Ay','')],[200,detailHtml.replace('12 Ay','')],[200,detailHtml.replace('100 Mbps','')],
    [200,detailHtml+lifeCard('Superbox 5G Evinde',50,'1.450')],[200,detailHtml.replace('1.400 TL/Ay','1.400 TL')]
  ];
  navigation(t,cases.flatMap(c=>[c[0],200]),cases.flatMap(c=>[c[1],intro+lifeCard('Superbox 5G Evinde',50,'1.400')]));
  const fallback=t.mock.method(localChrome,'request',async()=>null);
  for(const _ of cases){
    const result=await fetchSource(superbox);
    assert.equal(result.ok,false);assert.deepEqual(result.products,[]);
    assert.deepEqual(result.meta.pages.map(p=>p.ok),[false,true],result.error);
  }
  assert.equal(fallback.mock.callCount(),0);
});

test('Lifecell verifies explicit price terms and keeps separate quota offers',()=>{
  const fixed=(heading,card_text,option_text)=>parseDynamicLifecellVariant(life,{heading,card_text,option_text});
  const standard='Standart Paket 10 Mbps İndirme Hızı 12 Ay Taahhütlü Ücretsiz Kurulum 849 TL/Ay İncele';
  const prepaid='Peşin WiFi 10 Mbps İndirme Hızı 1.100 TL İncele';
  assert.deepEqual(fixed('Standart Paket',standard,'20 Mbps'),[]);
  assert.deepEqual(fixed('Peşin WiFi',prepaid,'20 Mbps'),[]);
  assert.deepEqual(fixed('Peşin WiFi',prepaid.replace('TL','TL/Ay'),'10 Mbps'),[]);
  assert.equal(fixed('Standart Paket',standard,'10 Mbps')[0].install_fee_try,0);
  assert.equal(fixed('Peşin WiFi',prepaid,'10 Mbps')[0].effective_monthly_try,null);
  const read=(card_text,option_text='100 Mbps')=>parseDynamicLifecellVariant(superbox,{heading:'Superbox 5G Evinde',option_text,card_text},true);
  for(const raw of ['1.700 TL/Ay','12 Ay 1.700 TL/Ay 3.900 TL/Ay','12 Ay 0 TL/Ay','12 Ay kurulum bedeli 500 TL'])
    assert.deepEqual(read(raw),[]);
  assert.equal(read('12 Ay 1.400 TL aylık')[0].price_monthly_try,1400);
  const [monthly]=read('1.700 TL/Ay 12 Aylık Abonelik');
  assert.equal(monthly.price_monthly_try,1700);assert.equal(monthly.duration_months,12);
  assert.notEqual(read('12 Ay 900 TL/Ay','100 GB')[0].product_key,read('12 Ay 900 TL/Ay','200 GB')[0].product_key);
});

test('new Lifecell baselines preserve history and a failed detail cannot trigger removals or suppress the next price change',async t=>{
  const db=new PGlite();t.after(()=>db.close());await db.exec(SCHEMA_SQL);
  navigation(t,[200,200,500,200,200,200],[detailHtml,intro,'',intro,detailHtml.replace('1.400','1.450'),intro]);
  const old={...superbox,revision:2,url:'https://www.lifecelldigital.com/paketler?altyapi=2'};
  const oldRows=[{name:'Superbox Evde',product_key:'legacy',price_monthly_try:799}];
  await scanHomeInternet(db,{sources:[old],fetcher:async()=>({ok:true,products:oldRows})});
  const scan=()=>scanHomeInternet(db,{sources:[superbox]});
  assert.equal((await scan()).ok,true);
  assert.equal((await scan()).ok,false);
  const interim=(await db.query('SELECT * FROM home_internet_scans ORDER BY id DESC')).rows;
  assert.deepEqual(interim[2].payload_json,oldRows);
  const retained=marketPayload([interim[0]],[],[interim[1]]);
  assert.equal(retained.products.length,4);assert.ok(retained.products.every(p=>p.stale));
  assert.equal((await db.query('SELECT * FROM home_internet_changes')).rows.length,0);
  assert.equal((await scan()).ok,true);
  const changes=await loadHomeInternetChanges(db,{end:new Date(Date.now()+1000)});
  assert.ok(changes.length>0&&changes.every(c=>c.change_type==='field_changed'&&c.source_url===superbox.url));
  assert.ok(changes.some(c=>c.field_name==='Aylık Ücret'&&c.old_value==='1400'&&c.new_value==='1450'));
});

test('Lifecell waits for each native speed selection and never treats an unopened dropdown as complete',async t=>{
  const native='<article><h3>WiFi</h3> <select><option value="a">10 Mbps</option> <option value="b">20 Mbps</option></select> 12 Ay <span>900</span> TL/Ay</article>';
  const closed='<article>Standart Paket <button class="speed-button" aria-haspopup="menu">10 Mbps İndirme Hızı</button> 12 Ay Taahhütlü 900 TL/Ay İncele</article>';
  navigation(t,[200,200],[native,closed],window=>{
    const select=window.document.querySelector('select');
    select?.addEventListener('change',()=>{
      const span=window.document.querySelector('span');
      span.setAttribute('aria-busy','true');
      window.setTimeout(()=>{
        span.textContent=select.value==='a'?'900':'1.250';
        span.removeAttribute('aria-busy');
      },400);
    });
  });
  const read=await fetchSource(life);
  assert.equal(read.ok,true,read.error);
  assert.deepEqual(read.products.map(p=>[p.speed_down_mbps,p.price_monthly_try]),[[10,900],[20,1250]]);
  const blocked=await fetchSource(life);
  assert.equal(blocked.ok,false);assert.match(blocked.error,/hız menüsü yüklenmedi/);
});

const chromeTiers=tiers.map(([speed,price])=>({heading:'Superbox 5G Evinde',option_text:'',
  card_text:'Superbox 5G Evinde '+speed+' Mbps '+price+' TL/AY 12 Aylık Abonelik Hemen Başvur'}));
const chromeCards=tiers.map(([speed,price],index)=>({id:String([413,399,400,401][index]),name:'Superbox 5G Evinde',
  benefits:speed+' Mbps 12 Ay Taahhüt',amount:price,unit:'TL/AY'}));
const timeout=()=>Object.assign(new Error('fetch failed'),{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});

test('two navigation timeouts can recover detail through Chrome without borrowing the intro status',async t=>{
  navigation(t,['timeout','timeout',503,'timeout','timeout',200],['','','','','',intro]);
  const mock=t.mock.method(localChrome,'request',async job=>{
    assert.equal(job.url,superbox.url);
    return {variants:chromeTiers};
  });
  const result=await fetchSource(superbox);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.meta.transport,'local-chrome');
  assert.equal(result.meta.pages[1].ok,false);
  assert.equal(result.products.length,4);
  assert.equal(result.products[1].price_monthly_try,1700);
  mock.mock.mockImplementation(async()=>({variants:chromeTiers.slice(1)}));
  const partial=await fetchSource(superbox);
  assert.equal(partial.ok,false);
  assert.deepEqual(partial.products,[]);
  assert.equal(mock.mock.callCount(),2);
});

test('KKTCELL local fallback reparses public fields, rejects missing tiers, and never retries HTTP/TLS or content failures',async t=>{
  const transport=t.mock.method(globalThis,'fetch',async()=>{throw timeout()});
  const local=t.mock.method(localChrome,'request',async job=>{
    assert.equal(job.slug,hub.slug);
    return {cards:[...chromeCards,...chromeCards],products:[{price_monthly_try:1}]};
  });
  const recovered=await fetchSource(hub);
  assert.equal(recovered.ok,true,recovered.error);
  assert.equal(recovered.meta.transport,'local-chrome');
  assert.equal(recovered.meta.direct_error,'UND_ERR_CONNECT_TIMEOUT');
  assert.deepEqual(recovered.products.map(p=>p.price_monthly_try),[1400,1700,2500,3900]);
  local.mock.mockImplementation(async()=>({cards:chromeCards.slice(1)}));
  const partial=await fetchSource(hub);
  assert.equal(partial.ok,false);assert.deepEqual(partial.products,[]);
  for(const status of [403,429,200]){
    transport.mock.mockImplementation(async()=>new Response('no cards',{status}));
    assert.equal((await fetchSource(hub)).ok,false);
  }
  transport.mock.mockImplementation(async()=>{throw Object.assign(new Error('certificate'),{code:'CERT_HAS_EXPIRED'})});
  assert.equal((await fetchSource(hub)).ok,false);
  assert.equal(local.mock.callCount(),2);
});

test('same-run Superbox check quarantines a mismatch, preserves the baseline, and publishes a confirmed price change',async t=>{
  const db=new PGlite();t.after(()=>db.close());await db.exec(SCHEMA_SQL);
  const rows=chromeTiers.map(v=>parseDynamicLifecellVariant(superbox,v,true)[0]);
  const popular=rows.map((p,i)=>({...p,source_slug:hub.slug,product_key:'tier-'+i}));
  const scan=(left,right)=>scanHomeInternet(db,{sources:[superbox,hub],fetcher:async source=>{
    const products=source.slug===hub.slug?right:left;
    return products?{ok:true,products}:{ok:false,products:[],status:'error',error:'timeout'};
  }});
  const baseline=await scan(rows,[...popular].reverse());
  assert.ok(baseline.sources.every(s=>s.ok&&s.meta.cross_check==='matched'));
  const changed=rows.map((p,i)=>i?p:{...p,price_monthly_try:1450});
  const mismatched=await scan(changed,popular);
  assert.ok(mismatched.sources.every(s=>!s.ok&&!s.parsed_count&&s.meta.cross_check==='conflict'));
  const missing=await scan(rows.slice(1),popular);
  assert.ok(missing.sources.every(s=>!s.ok));
  const incomplete=await scan(rows.slice(1),null);
  assert.ok(incomplete.sources.every(s=>!s.ok&&s.meta.cross_check==='unavailable'));
  const single=await scan(rows,null);
  assert.equal(single.sources.find(s=>s.slug===superbox.slug).ok,true);
  assert.equal(single.sources.find(s=>s.slug===hub.slug).ok,false);
  assert.equal((await db.query('SELECT * FROM home_internet_changes')).rows.length,0);
  await scan(changed,popular.map((p,i)=>i?p:{...p,price_monthly_try:1450}));
  const events=(await db.query('SELECT * FROM home_internet_changes')).rows;
  assert.equal(events.length,2);
  assert.ok(events.every(e=>e.field_name==='Aylık Ücret'&&e.old_value==='1400'&&e.new_value==='1450'));
  assert.deepEqual((await db.query('SELECT payload_json FROM home_internet_scans WHERE source_slug=$1 ORDER BY id LIMIT 1',[superbox.slug])).rows[0].payload_json,rows);
});
