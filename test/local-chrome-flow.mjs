// End-to-end recovery using offline fixtures, real browser controls and a
// loopback server. A browser request is always answered here or aborted.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import express from 'express';
import puppeteer from 'puppeteer';
import {createLocalChromeBroker,localChrome} from '../src/local-chrome-broker.js';
import {CHROME_PAGES,captureChromeEvidence} from '../src/local-chrome-pages.js';
import {HOME_INTERNET_SOURCES,fetchSource,closeHomeInternetBrowser} from '../src/home-internet.js';
import {pollOnce} from '../scripts/local-chrome.js';

const tariffs=[[413,50,'1.400'],[399,100,'1.700'],[400,200,'2.500'],[401,300,'3.900']];
const menu=`<script>
function openMenu(button) {
  document.querySelectorAll('[role=menuitem]').forEach(x=>x.remove());
  for(const speed of (button.dataset.peşin==='yes'?[10,20,30]:[Number(button.querySelector('span').textContent)])){
    const item=document.createElement('button');
    item.setAttribute('role','menuitem'); item.innerText=speed+'Mbps';
    item.onclick=()=>{
      button.querySelector('span').innerText=speed;
      button.closest('.home-internet-card').querySelector('.price').innerText=({10:'1.100',20:'1.250',30:'1.500'})[speed];
      document.querySelectorAll('[role=menuitem]').forEach(x=>x.remove());
    };
    document.body.appendChild(item);
  }
}
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('[role=menuitem]').forEach(x=>x.remove())});
</script>`;
const fixed=[['Standart Paket',10,'849'],['Aile Paketi',20,'999'],['Pro Paket',30,'1.299'],['Oyuncu Paketi',10,'1.350'],
  ['Peşin WiFi',10,'1.100'],['Superbox 5G Evinde',50,'1.400']];
const pages={
  fixed:menu+fixed.map(([name,speed,price])=>{
    const prepaid=name==='Peşin WiFi';
    return `<div class="home-internet-card"><div class="header"><div class="card-title">${name}</div>
      <button onclick="openMenu(this)" data-peşin="${prepaid?'yes':'no'}" class="ant-dropdown-trigger speed-button"><span>${speed}</span> Mbps İndirme Hızı</button>
      ${prepaid?'':'<div>12 Ay Taahhütlü</div><div>Ücretsiz Kurulum</div>'}</div>
      <div class="card-footer"><span class="price">${price}</span> ${prepaid?'TL':'TL/Ay'} <button>İncele</button></div></div>`;
  }).join(''),
  detail:'<h1>Superbox 5G Evinde</h1>'+tariffs.map(([,speed,price])=>
    `<div class="package-card"><span class="package-title">Superbox 5G Evinde</span>
      <div class="package-detail">${speed} Mbps</div><div class="package-price"><div class="price-line">${price} TL/AY</div>
      <div class="subscription-note">12 Aylık Abonelik</div></div><button>Hemen Başvur</button></div>`).join(''),
  info:'<h1>Superbox 5G</h1><h2>Superbox Nasıl Çalışır?</h2><button>Hemen Başvur</button>',
  popular:[...tariffs,...tariffs].map(([id,speed,price])=>
    `<a class="c-home-superbox-pack" href="https://online.lifecelldigital.com/ev-interneti-basvurusu?priceId=${id}">
    <div class="c-h-pack-title">Superbox 5G Evinde</div><div class="c-h-pack-benefits">${speed} Mbps 12 Ay Taahhüt</div>
    <span class="active-price"><span>${price}</span><sup>TL/AY</sup></span></a>`).join('')
};
const token=randomBytes(32).toString('hex');
const broker=createLocalChromeBroker({token,timeoutMs:30000});
const app=express();app.use(express.json());broker.register(app);
const server=app.listen(0,'127.0.0.1');await once(server,'listening');
const originalFetch=globalThis.fetch,originalLaunch=puppeteer.launch,originalRequest=localChrome.request;
const fetchImpl=(url,options)=>originalFetch('http://127.0.0.1:'+server.address().port+new URL(url).pathname,options);
const executablePath=process.env.PUPPETEER_EXECUTABLE_PATH||['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(existsSync);
let browser;
try{
  browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const visited=[];
  const capture=async target=>{
    visited.push(target.kind);
    const page=await browser.newPage();
    try{
      await page.setRequestInterception(true);
      page.on('request',req=>req.url()===target.url?
        req.respond({status:200,contentType:'text/html; charset=utf-8',body:'<nav>Görme engelliler için erişilebilirliği etkinleştirin</nav>'+pages[target.kind]}):
        req.abort());
      await page.goto(target.url,{waitUntil:'domcontentloaded'});
      return await captureChromeEvidence(page,target);
    }finally{await page.close()}
  };
  globalThis.fetch=async()=>{throw Object.assign(new Error('offline'),{code:'UND_ERR_CONNECT_TIMEOUT'})};
  puppeteer.launch=async()=>({
    once(){},close:async()=>{},
    newPage:async()=>({setViewport(){},setUserAgent(){},setCacheEnabled(){},setBypassServiceWorker(){},setRequestInterception(){},on(){},
      goto:async()=>{throw Object.assign(new Error('offline'),{name:'TimeoutError'})},close:async()=>{}})
  });
  localChrome.request=async job=>{
    assert.equal(await pollOnce({token,fetchImpl,capture}),false);
    const response=broker.request(job);
    assert.equal(await pollOnce({token,fetchImpl,capture}),true);
    return response;
  };
  const results={};
  for(const target of CHROME_PAGES.filter(p=>p.kind!=='info')){
    const source=HOME_INTERNET_SOURCES.find(s=>s.slug===target.slug);
    const result=await fetchSource(source);
    assert.equal(result.ok,true,target.kind+' '+JSON.stringify(result.meta)+' '+result.error);
    assert.equal(result.meta.transport,'local-chrome');
    results[target.kind]=result;
  }
  assert.deepEqual(visited,['fixed','detail','info','popular']);
  const rows=results.fixed.products;
  assert.equal(rows.length,7);
  assert.deepEqual(rows.slice(0,4).map(p=>p.price_monthly_try),[849,999,1299,1350]);
  assert.ok(rows.slice(0,4).every(p=>p.install_fee_try===0&&p.duration_months===12));
  assert.deepEqual(rows.slice(4).map(p=>[p.speed_down_mbps,p.total_price_try]),[[10,1100],[20,1250],[30,1500]]);
  assert.ok(rows.slice(4).every(p=>p.price_status==='prepaid'&&p.duration_months===null&&p.effective_monthly_try===null));
  for(const result of [results.detail,results.popular]){
    assert.deepEqual(result.products.map(p=>[p.speed_down_mbps,p.price_monthly_try,p.duration_months]),
      [[50,1400,12],[100,1700,12],[200,2500,12],[300,3900,12]]);
  }
  assert.equal(results.detail.meta.pages[1].ok,true);
  console.log('Offline Chrome recovery OK: 4 pages, 7 fixed variants, 4 matching tiers per Superbox source.');
}finally{
  globalThis.fetch=originalFetch;puppeteer.launch=originalLaunch;localChrome.request=originalRequest;
  await browser?.close();await closeHomeInternetBrowser();server.close();
}
