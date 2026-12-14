import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import puppeteer from 'puppeteer';
import {JSDOM} from 'jsdom';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {HOME_INTERNET_SOURCES,parseDynamicLifecellVariant,parserFor,scanHomeInternet,fetchSource,closeHomeInternetBrowser} from '../src/home-internet.js';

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

function navigation(t,attempts,html='<article>Superbox 5G Evinde <button class="speed-button">100 Mbps İndirme Hızı</button> 12 Ay Taahhütlü 1.700 TL/Ay İncele</article>'){
  const events=[];
  t.mock.method(puppeteer,'launch',async()=>{
    events.push('launch');
    const browser=new EventEmitter();
    browser.close=async()=>browser.emit('disconnected');
    browser.newPage=async()=>{
      const page=new EventEmitter();
      const dom=new JSDOM(html,{runScripts:'outside-only'});
      const {window}=dom;
      window.scrollTo=()=>{};
      Object.defineProperty(window.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
      const run=(fn,arg)=>window.eval('('+fn.toString()+')')(arg);
      Object.assign(page,{
        setViewport:async()=>{},setUserAgent:async()=>{},setCacheEnabled:async()=>{},setBypassServiceWorker:async()=>{},
        setRequestInterception:async()=>{},mainFrame:()=>page,keyboard:{press:async()=>{}},
        goto:async(url,settings)=>{
          events.push(settings.waitUntil);
          const step=attempts.shift();
          if(step==='timeout'){
            browser.emit('disconnected');
            throw Object.assign(new Error('Navigation timeout'),{name:'TimeoutError'});
          }
          page.url=()=>step==='redirect'?'https://www.lifecelldigital.com/paketler':url;
          return {ok:()=>step===200||step==='redirect',status:()=>step==='redirect'?200:step,url:page.url};
        },
        waitForFunction:async fn=>{events.push('ready');assert.ok(run(fn))},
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
  const events=navigation(t,['timeout',200]);
  const result=await fetchSource(source('lifecell-digital-superbox'));
  assert.equal(result.ok,true,result.error);
  assert.equal(result.meta.navigation_attempts,2);
  assert.deepEqual(result.products.map(p=>[p.name,p.speed_down_mbps,p.price_monthly_try,p.technology]),[['Superbox 5G Evinde',100,1700,'5G FWA']]);
  assert.deepEqual(events,['launch','domcontentloaded','close','launch','domcontentloaded','ready','close']);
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
test('Lifecell rejects HTTP denials and lost infrastructure filters without retries or invented packages',async t=>{
  const events=navigation(t,[403,'redirect']);
  for(const [slug,expected] of [['lifecell-digital-home',/HTTP 403/],['lifecell-digital-superbox',/paket filtresi/]]){
    const res=await fetchSource(source(slug));
    assert.equal(res.ok,false);assert.deepEqual(res.products,[]);assert.match(res.error,expected);
  }
  assert.deepEqual(events,['launch','domcontentloaded','close','domcontentloaded','close']);
});
