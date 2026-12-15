import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {validateObservation} from '../src/social-watch.js';
import {HOME_INTERNET_SOURCES,marketPayload} from '../src/home-internet.js';
import {normalizeOffer} from '../src/isp-economics.js';

async function fixture(campaigns=[],configure=()=>{},admin=true){
  const source=HOME_INTERNET_SOURCES.find(x=>x.slug==='kibrisonline-home');
  const products=Array.from({length:5},(_,i)=>normalizeOffer({source_slug:source.slug,provider:source.provider,name:i===0?'<img src=x onerror=alert(1)>':'Plan '+i,technology:'WDSL',duration_months:12,bonus_months:2,total_price_try:1000+i*100,speed_down_mbps:10+i,product_key:'plan'+i,source_url:source.url}));
  const data=marketPayload([{source_slug:source.slug,captured_at:new Date().toISOString(),status:'ok',parsed_count:5,payload_json:products,source_meta_json:{parser_version:'home-isp-2'}}],[]);
  data.campaigns=campaigns;
  configure(data);
  const dom=new JSDOM('<main class="shell"></main>',{url:'https://marketspulse.cloud/#home',runScripts:'outside-only'});
  dom.window.fetch=async url=>({ok:true,json:async()=>url.includes('social-observations')?{rows:[{id:1,brand:'Telsim',kind:'ad',source_url:'https://www.facebook.com/kktctelsim',note:'<script>alert(1)</script>',created_at:new Date().toISOString()}]}:data});
  dom.window.MarketPulseAccess={ready:Promise.resolve({role:admin?'admin':'standard'}),isAdmin:()=>admin};
  dom.window.eval(await readFile(new URL('../public/home-internet.js',import.meta.url),'utf8'));
  await new Promise(r=>setTimeout(r,30));await dom.window.HomeInternetUI.load();
  return dom;
}
test('home views expose comparison, all BTHK companies and last source panel',async()=>{
  const dom=await fixture();try{
    const d=dom.window.document;
    assert.equal(d.querySelectorAll('#hiCompanies tr').length,29);
    assert.equal(d.querySelector('#hiTrackingBottom').lastElementChild.querySelector('strong').textContent,'Kaynak Sağlığı ve İzlenen Kaynaklar');
    assert.ok(d.querySelector('#hiTrackingTop').compareDocumentPosition(d.querySelector('#hiProducts'))&4);
    assert.equal(d.querySelectorAll('#hiProducts img').length,0);
    const picks=[...d.querySelectorAll('[data-pick]')];
    for(const p of picks){p.checked=true;p.dispatchEvent(new dom.window.Event('change',{bubbles:true}))}
    assert.match(d.querySelector('#hiMessage').textContent,/en fazla 4/);
    dom.window.HomeInternetUI.setView('compare');
    assert.equal(d.querySelector('#hiCompareView').hidden,false);
    assert.equal(d.querySelectorAll('.hi-comparison thead th').length,5);
    assert.match(d.querySelector('#hiCompareResult').textContent,/otomatik eşdeğerlik/);
    d.querySelector('[data-clear-selection]').click();assert.equal(d.querySelector('#hiSelectedCount').textContent,'');
  }finally{dom.window.close()}
});
test('tracked sources and provider choices omit archives and shared aliases without hiding history or companies',async()=>{
  const dom=await fixture([],data=>{
    data.changes=[{id:1,source_slug:'goldsurf-home',product_family:'fixed',provider:'Gold Surf',product_name:'Gold 10',
      change_type:'field_changed',field_name:'Aylık Ücret',old_value:'950',new_value:'990',detected_at:data.generated_at}];
  });
  try{
    const d=dom.window.document;
    const active=HOME_INTERNET_SOURCES.filter(s=>!s.retired&&!s.catalog_source);
    assert.equal(d.querySelector('#hiSourceCount').textContent,active.length+' kaynak');
    assert.deepEqual([...d.querySelectorAll('#hiSources .hi-source b a')].map(a=>a.href),active.map(s=>s.url));
    const providers=[...d.querySelectorAll('#hiProvider option')].map(o=>o.value);
    assert.deepEqual(new Set(providers),new Set(['Tümü',...active.map(s=>s.provider)]));
    assert.match(d.querySelector('#hiChangeProvider').textContent,/Gold Surf/);
    assert.match(d.querySelector('#hiChanges').textContent,/Gold 10/);
    assert.match(d.querySelector('#hiSocialCards').textContent,/Gold Surf/);
    const row=[...d.querySelectorAll('#hiCompanies tr')].find(row=>row.textContent.includes('Gold Surf Internet Ltd.'));
    assert.ok(row.querySelector('a[href="https://www.gold-surf.com/"]'));
    assert.equal(row.querySelector('.hi-source-links a'),null);
    assert.match(d.querySelector('#hiCompanies').textContent,/Vodafone Evde • Sabit Genişbant/);
    assert.doesNotMatch(d.querySelector('#hiCompanies').textContent,/Özgür Paketler/);
  }finally{dom.window.close()}
});
test('legacy Superbox detail link uses only its own page result and handles missing checks',async()=>{
  let source;
  const dom=await fixture([],data=>{
    source=data.sources.find(s=>s.slug==='lifecell-digital-superbox');
    delete source.info_url;
    source.url='https://www.lifecelldigital.com/superbox-nedir';
    source.detail_url='https://www.lifecelldigital.com/paketler/superbox-5g-evinde';
  });
  try{
    const d=dom.window.document;
    const detail=()=>d.querySelector('#hiSources a[href="'+source.detail_url+'"]');
    assert.match(detail().textContent,/5G Evinde paket detayı/);
    assert.match(detail().parentElement.textContent,/Kontrol bekleniyor/);
    const row=detail().closest('.hi-source');
    assert.equal(row.querySelector('b a').href,source.url);
    source.meta.pages=[{url:source.url,ok:true,count:5},{url:source.detail_url,ok:false,http_status:503}];
    await dom.window.HomeInternetUI.load();
    assert.match(detail().parentElement.textContent,/Doğrulanamadı \(HTTP 503\)/);
    assert.match(detail().closest('.hi-source').textContent,/Tanıtım sayfası · Doğrulandı · 5 teklif/);
    source.meta.pages=[{url:source.detail_url,ok:true,count:2},{url:source.url,ok:false}];
    await dom.window.HomeInternetUI.load();
    assert.match(detail().parentElement.textContent,/Doğrulandı · 2 teklif/);
    source.meta.pages=[{url:source.url,ok:true,count:5}];
    await dom.window.HomeInternetUI.load();
    assert.match(detail().parentElement.textContent,/Kontrol bekleniyor/);
  }finally{dom.window.close()}
});
test('admin separates the Superbox price check from informational access and the local Chrome transport',async()=>{
  let life,kkt,fixed;
  const dom=await fixture([],data=>{
    life=data.sources.find(s=>s.slug==='lifecell-digital-superbox');
    kkt=data.sources.find(s=>s.slug==='kktcell-superbox');
    fixed=data.sources.find(s=>s.slug==='lifecell-digital-home');
    Object.assign(life,{status:'ok',parsed_count:4,url:'https://www.lifecelldigital.com/paketler/superbox-5g-evinde',
      info_url:'https://www.lifecelldigital.com/superbox-nedir'});
    life.meta={cross_check:'matched',pages:[
      {role:'info',url:life.info_url,ok:true,count:0,transport:'local-chrome'},
      {role:'pricing',url:life.url,ok:true,count:4}
    ]};
    kkt.meta={transport:'local-chrome',cross_check:'matched'};
    fixed.meta={transport:'local-chrome',cross_check:'conflict'};
  });
  try{
    const d=dom.window.document;
    const row=s=>d.querySelector('#hiSources b a[href="'+s.url+'"]').closest('.hi-source');
    const info=()=>row(life).querySelector('a[href="'+life.info_url+'"]').parentElement;
    const active=HOME_INTERNET_SOURCES.filter(s=>!s.retired&&!s.catalog_source).length;
    assert.equal(d.querySelectorAll('#hiSources .hi-source').length,active);
    assert.equal(d.querySelector('#hiSourceCount').textContent,active+' kaynak');
    assert.match(info().textContent,/Tanıtım sayfası.*Erişilebilir · Yerel Chrome/);
    assert.doesNotMatch(row(life).textContent,/0 teklif/);
    assert.match(row(life).textContent,/5G Evinde paket detayı · Doğrulandı · 4 teklif/);
    assert.doesNotMatch(row(life).querySelector('.hi-source-meta').textContent,/Yerel Chrome/);
    for(const source of [kkt,fixed])assert.match(row(source).querySelector('.hi-source-meta').textContent,/Yerel Chrome/);
    for(const source of [kkt,life])assert.match(row(source).textContent,/5G Evinde fiyatları iki kaynakta da aynı/);
    assert.doesNotMatch(row(fixed).textContent,/5G Evinde fiyatları/);
    life.meta.pages[0]={role:'info',url:life.info_url,ok:false,http_status:503};
    life.meta.transport='local-chrome';
    life.meta.cross_check='unavailable';
    kkt.meta.cross_check='conflict';
    await dom.window.HomeInternetUI.load();
    assert.match(info().textContent,/Erişilemedi \(HTTP 503\)/);
    assert.doesNotMatch(info().textContent,/Yerel Chrome|teklif/);
    assert.match(row(life).querySelector('.hi-source-meta').textContent,/Yerel Chrome.*4 teklif/);
    assert.match(row(life).textContent,/5G Evinde fiyatları karşılaştırılamadı/);
    assert.match(row(kkt).textContent,/5G Evinde fiyatları iki kaynakta farklı/);
  }finally{dom.window.close()}
});
test('Peşin WiFi displays a total without a fictitious monthly price and standard users see no source diagnostics',async()=>{
  const dom=await fixture([],data=>{
    const source=data.sources.find(s=>s.slug==='lifecell-digital-home');
    data.sources.find(s=>s.slug==='kktcell-superbox').meta={cross_check:'conflict',transport:'local-chrome'};
    const p=normalizeOffer({source_slug:source.slug,provider:source.provider,source_url:source.url,
      product_key:'wifi-prepaid',name:'Peşin WiFi',technology:'WDSL',speed_down_mbps:10,
      price_status:'prepaid',total_price_try:1100,duration_months:null});
    data.products.push(p);
    data.changes=[{id:1,source_slug:source.slug,provider:p.provider,product_name:p.name,
      change_type:'added',new_value:JSON.stringify(p),detected_at:data.generated_at}];
  },false);
  try{
    const d=dom.window.document;
    assert.equal(d.querySelector('#hiSources'),null);
    assert.doesNotMatch(d.body.textContent,/Yerel Chrome|5G Evinde fiyatları/);
    const pick=d.querySelector('[data-pick="wifi-prepaid"]');
    const row=pick.closest('tr');
    assert.equal(row.cells[5].textContent,'1.100 TL peşin');
    assert.equal(row.cells[6].textContent,'—');
    assert.doesNotMatch(row.textContent,/Fiyat yayımlanmıyor|1 ay/);
    assert.match(d.querySelector('#hiChanges').textContent,/1\.100 TL peşin/);
    assert.equal(d.querySelectorAll('#hiKpis strong')[2].textContent,'6');
    d.querySelector('[data-pick="plan0"]').click();pick.click();
    const compare=label=>[...d.querySelectorAll('.hi-comparison tbody tr')].find(r=>r.cells[0].textContent===label).cells[2].textContent;
    assert.equal(compare('Toplam paket'),'1.100 TL peşin');
    assert.equal(compare('Efektif aylık'),'—');
    assert.equal(compare('12 ay eşdeğer'),'—');
  }finally{dom.window.close()}
});
test('social view distinguishes brand search, manual notes and separate visual analysis',async()=>{
  const dom=await fixture();try{
    const d=dom.window.document;dom.window.HomeInternetUI.setView('social');await new Promise(r=>setTimeout(r,30));
    assert.equal(d.querySelector('#hiMarketViews').hidden,true);
    assert.match(d.querySelector('#hiSocialView').textContent,/Reklam görselleri ayrı analiz ediliyor/);
    assert.match(d.querySelector('#hiSocialCards').textContent,/Marka araması/);
    assert.equal(d.querySelectorAll('#hiObservations script').length,0);
    const select=d.querySelector('#hiAdCountry');select.value='CY';select.dispatchEvent(new dom.window.Event('change'));
    const telsim=[...d.querySelectorAll('#hiSocialCards a')].find(a=>a.href.includes('164143610515'));
    assert.equal(new URL(telsim.href).searchParams.get('country'),'CY');
  }finally{dom.window.close()}
});
test('observation input accepts only known brands and official HTTPS social domains',()=>{
  const input={brand:'Telsim',kind:'ad',source_url:'https://www.facebook.com/ads/library/?id=123',note:'Yeni kampanya'};
  assert.equal(validateObservation(input,HOME_INTERNET_SOURCES).brand,'Telsim');
  for(const change of [{brand:'Unknown'},{kind:'email'},{source_url:'https://facebook.com.evil.example/a'},{source_url:'javascript:alert(1)'},{source_url:'https://user:pass@facebook.com/a'},{note:'x'}])assert.throws(()=>validateObservation({...input,...change},HOME_INTERNET_SOURCES));
});
test('campaigns show expiry separately from prices, escape content and hide in FWA view',async()=>{
  const dom=await fixture([{provider:'FixNet',name:'Eski hediye',availability:'expired',expires_at:'2025-07-30',campaign_text:'<img src=x onerror=alert(1)>',url:'https://www.fixnetbroadband.com/kampanyalar',verified_at:new Date().toISOString()}]);
  try{
    const d=dom.window.document;
    assert.match(d.querySelector('#hiCampaigns').textContent,/Süresi doldu/);
    assert.match(d.querySelector('#hiCampaignCount').textContent,/0 güncel aktif/);
    assert.equal(d.querySelectorAll('#hiCampaigns img').length,0);
    assert.doesNotMatch(d.querySelector('#hiProducts').textContent,/Eski hediye/);
    dom.window.HomeInternetUI.setFamily('fwa');assert.equal(d.querySelector('#hiCampaignPanel').hidden,true);
  }finally{dom.window.close()}
});

test('social observation endpoint persists validated notes and blocks cross-site writes',async()=>{
  const {default:express}=await import('express');
  const {PGlite}=await import('@electric-sql/pglite');
  const {SCHEMA_SQL}=await import('../src/schema.js');
  const {registerSocialWatchRoutes}=await import('../src/social-watch.js');
  const db=new PGlite();await db.exec(SCHEMA_SQL);
  const app=express();app.use(express.json());app.use((req,res,next)=>{req.appUser={id:null,role:'admin'};next()});
  registerSocialWatchRoutes(app,db,HOME_INTERNET_SOURCES);
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const url='http://127.0.0.1:'+server.address().port+'/api/home-internet/social-observations';
  const body={brand:'Telsim',kind:'ad',source_url:'https://www.facebook.com/kktctelsim',note:'Yeni kampanya'};
  try{
    const bad=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://other.example'},body:JSON.stringify(body)});assert.equal(bad.status,403);
    const saved=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(saved.status,201);
    const data=await (await fetch(url)).json();assert.equal(data.rows.length,1);assert.equal(data.rows[0].note,body.note);assert.equal(data.mode,'manual');
  }finally{await new Promise(r=>server.close(r));await db.close()}
});
