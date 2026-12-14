import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import puppeteer from 'puppeteer';
import {JSDOM} from 'jsdom';
import {PGlite} from '@electric-sql/pglite';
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
  assert.deepEqual(rows.map(p=>[p.product_key,p.speed_down_mbps,p.price_monthly_try,p.technology]),
    tiers.map(([id,speed,price])=>['kktcell-superbox|'+id+'|12',speed,Number(price.replace('.','')),'5G FWA']));
  assert.deepEqual(parserFor(hub,html+html.replace('1.400','1.450')).products,[]);
  assert.deepEqual(parserFor(hub,html.replace('priceId=413','otherId=413')).products,[]);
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
  const events=navigation(t,['timeout',200,200]);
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
  const events=navigation(t,[403,'redirect',200]);
  for(const [slug,expected] of [['lifecell-digital-home',/HTTP 403/],['lifecell-digital-superbox',/sayfa adresi/]]){
    const res=await fetchSource(source(slug));
    assert.equal(res.ok,false);assert.deepEqual(res.products,[]);assert.match(res.error,expected);
  }
  assert.deepEqual(events,['launch','domcontentloaded','close','domcontentloaded','close','domcontentloaded','ready','close']);
});

const life=source('lifecell-digital-home'),superbox=source('lifecell-digital-superbox');
const detailLink='<article><h2>Superbox 5G Evinde</h2><a href="/paketler/superbox-5g-evinde">İncele</a></article>';
const lifeCard=(name,speed,price)=>'<article><h3>'+name+'</h3> '+speed+' Mbps 12 Ay Taahhütlü '+price+' TL/Ay</article>';
const tiers=[[50,'1.400'],[100,'1.700'],[200,'2.500'],[300,'3.900']];
const detailHtml='<h1>Superbox 5G Evinde</h1><table>'+tiers.map(([speed,price])=>'<tr><td>'+speed+' Mbps</td> <td>12 Ay</td> <td>'+price+' TL/Ay</td></tr>').join('')+'</table>'+
  '<details><summary>Sıkça Sorulan Sorular</summary>'+lifeCard('Superbox 5G Evinde',25,'50')+'</details>';

test('Lifecell uses only the unfiltered catalogue and the three official Superbox pages',()=>{
  assert.equal(life.url,'https://www.lifecelldigital.com/paketler');
  assert.equal(source('kktcell-home').url,life.url);
  assert.equal(superbox.url,'https://www.lifecelldigital.com/superbox-nedir');
  assert.equal(superbox.detail_url,'https://www.lifecelldigital.com/paketler/superbox-5g-evinde');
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

test('Superbox landing page can link to the verified detail, including four different speeds',async t=>{
  const events=navigation(t,['http2',200,200],['',detailLink,detailHtml]);
  const result=await fetchSource(superbox);
  assert.equal(result.ok,true,result.error);
  assert.ok(events.includes('retry-http1'));
  assert.deepEqual(result.meta.pages.map(p=>[p.url,p.ok,p.count]),[[superbox.url,true,0],[superbox.detail_url,true,4]]);
  assert.deepEqual(result.products.map(p=>[p.speed_down_mbps,p.price_monthly_try]),[[50,1400],[100,1700],[200,2500],[300,3900]]);
  assert.ok(result.products.every(p=>p.source_url===superbox.detail_url&&p.product_url===superbox.detail_url&&p.technology==='5G FWA'));
});

test('a partial, empty, wrong-family or conflicting Lifecell Superbox read cannot publish a smaller catalogue',async t=>{
  const first=lifeCard('Superbox 5G Evinde',50,'1.400');
  const cases=[
    [[200,503],[first,''],[true,false]],
    [[503,200],['',detailHtml],[false,true]],
    [[200,200],[first,'Paket bilgileri yükleniyor...'],[true,false]],
    [[200,200],[first,lifeCard('Standart Paket',50,'1.400')],[true,false]],
    [[200,200],[first,detailHtml.replace('1.400 TL/Ay','')],[true,false]],
    [[200,200],[first,detailHtml.replace('12 Ay','')],[true,false]],
    [[200,200],[first,detailHtml.replace('100 Mbps','')],[true,false]],
    [[200,200],[first,detailHtml.replace('1.400','1.450')],[true,true]]
  ];
  navigation(t,cases.flatMap(c=>c[0]),cases.flatMap(c=>c[1]));
  for(const [,,expected] of cases){
    const result=await fetchSource(superbox);
    assert.equal(result.ok,false);assert.deepEqual(result.products,[]);
    assert.deepEqual(result.meta.pages.map(p=>p.ok),expected,result.error);
    if(expected.every(Boolean))assert.match(result.error,/çelişkili/);
  }
});

test('Lifecell verifies explicit price terms and keeps separate quota offers',()=>{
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
  navigation(t,[200,200,200,500,200,200],[detailLink,detailHtml,detailLink,'',detailLink,detailHtml.replace('1.400','1.450')]);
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
  assert.ok(changes.length>0&&changes.every(c=>c.change_type==='field_changed'&&c.source_url===superbox.detail_url));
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
