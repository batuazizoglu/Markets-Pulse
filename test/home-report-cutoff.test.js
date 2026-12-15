import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {HOME_INTERNET_SOURCES,getHomeInternetMarket,marketPayload} from '../src/home-internet.js';
import {buildReportContext,sourceHealth} from '../src/report-data.js';
import {renderReportHtml} from '../src/report-render.js';
import {buildDailyBrief} from '../src/daily-brief.js';

const now='2024-12-14T06:00:00.000Z',later='2024-12-14T06:00:00.001Z';
const metadata=slug=>({parser_version:'home-isp-2',
  source_revision:HOME_INTERNET_SOURCES.find(s=>s.slug===slug).revision||1});

test('historical home reads with no checks never bootstrap the live scanner',async()=>{
  const pool={query:async sql=>{
    assert.match(sql,/^SELECT /i,'a report cannot initiate a scan or mutate history');
    return {rows:[]};
  }};
  const home=await getHomeInternetMarket(pool,{days:1,now});
  assert.equal(home.products.length,0);
  assert.ok(home.sources.every(s=>s.retired||s.status==='pending'));
});

test('daily report freezes both latest and fallback checks and rejects incompatible snapshots',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(SCHEMA_SQL);
  const scan=(slug,at,status,name,meta={})=>db.query(`INSERT INTO home_internet_scans
    (source_slug,provider,source_name,source_url,captured_at,status,parsed_count,payload_json,source_meta_json)
    VALUES($1,'ISP',$1,'https://example.com',$2,$3,$4,$5::jsonb,$6::jsonb)`,
    [slug,at,status,name?1:0,JSON.stringify(name?[{name,source_slug:slug,product_family:slug==='telsim-redbox'?'fwa':'fixed'}]:[]),
      JSON.stringify({...metadata(slug),...meta})]);
  await scan('extend-wdsl',now,'ok','Before cutoff');
  await scan('extend-wdsl',later,'error');
  await scan('extend-fiber',now,'ok','Wrong parser',{parser_version:'legacy'});
  await scan('telsim-home',now,'ok','Wrong revision',{source_revision:999});
  await scan('telsim-redbox',now,'ok','Retained');
  await scan('telsim-redbox',now,'error'); // same timestamp, larger ID wins
  await scan('telsim-redbox',later,'ok','Future recovery');
  await scan('kktcell-superbox',later,'ok','Superbox Future');
  const ctx=await buildReportContext(db,'daily',{now},{
    currentBenchmark:async()=>({overall_score:null,segment_scores:[]}),sourceHealth,getHomeInternetMarket
  });
  const {fixed,fwa}=ctx.daily_home;
  assert.deepEqual(fixed.products.map(p=>[p.name,p.stale]),[['Before cutoff',false]]);
  assert.deepEqual(fwa.products.map(p=>[p.name,p.stale]),[['Retained',true]]);
  assert.equal(fwa.sources.find(s=>s.slug==='telsim-redbox').status,'error');
  assert.equal(fwa.sources.find(s=>s.slug==='kktcell-superbox').status,'pending');
  const {domains}=buildDailyBrief(ctx).coverage;
  assert.equal(domains.find(d=>d.domain==='fixed').checked,1);
  assert.equal(domains.find(d=>d.domain==='fwa').checked,0);
});

test('campaign expiration uses the report day in Famagusta and future rows cannot supply evidence',()=>{
  const slug='fixnet-campaigns';
  const scan={source_slug:slug,status:'ok',captured_at:'2024-12-13T21:59:00Z',
    source_meta_json:{...metadata(slug),campaigns:[{availability:'active',expires_at:'2024-12-13'}]}};
  const read=at=>marketPayload([scan],[],[],{now:at}).campaigns[0];
  assert.equal(read('2024-12-13T21:59:59Z').availability,'active');
  assert.equal(read('2024-12-13T22:00:00Z').availability,'expired');
  const future={...scan,captured_at:later};
  assert.deepEqual(marketPayload([future],[],[future],{now}).campaigns,[]);
});

test('reports count independent home catalogues, preserve archived events and keep stale prices out of comparisons',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(SCHEMA_SQL);
  const archived=['airmax-home','cyprus-sky-home','goldsurf-home','longnet-home','primenet-home','primenet-business','multimax-ozgur'];
  const shared=['kktcell-home','vodafone-evde-home'];
  const when='2024-12-14T05:00:00Z';
  const scan=async(slug,status,products=[],meta={})=>db.query(`INSERT INTO home_internet_scans
    (source_slug,provider,source_name,source_url,captured_at,status,parsed_count,payload_json,source_meta_json)
    VALUES($1,'ISP',$1,'https://example.com',$2,$3,$4,$5::jsonb,$6::jsonb)`,
    [slug,when,status,products.length,JSON.stringify(products),JSON.stringify({...metadata(slug),...meta})]);
  for(const slug of [...archived,...shared])await scan(slug,'error');
  await db.query(`INSERT INTO home_internet_changes(source_slug,provider,product_name,detected_at,change_type)
    VALUES('primenet-home','Primenet','Historical fixed plan',$1,'removed')`,[when]);
  const offer={brand:'Superbox',product_family:'fwa',name:'Superbox 5G Evinde',technology:'5G FWA',effective_monthly_try:1700};
  await scan('kktcell-superbox','ok',[{...offer,source_slug:'kktcell-superbox',product_key:'current'}]);
  await scan('lifecell-digital-superbox','ok',[{...offer,source_slug:'lifecell-digital-superbox',product_key:'old',effective_monthly_try:123}]);
  await scan('lifecell-digital-superbox','error',[],{pages:[{ok:true},{ok:false}]});
  const loaders={
    currentBenchmark:async()=>({overall_score:null,segment_scores:[]}),sourceHealth,
    getHomeInternetMarket:(pool,options)=>getHomeInternetMarket(pool,{...options,now})
  };
  const report=type=>buildReportContext(db,type,{now},loaders);
  for(const type of ['daily','weekly','monthly']){
    const ctx=await report(type),{fixed,fwa}=ctx.daily_home;
    assert.equal(fixed.sources.length,44);
    assert.ok(fixed.sources.every(s=>![...archived,...shared].includes(s.slug)));
    assert.equal(fwa.sources.length,3);
    assert.equal(fwa.sources.find(s=>s.slug==='lifecell-digital-superbox').status,'error');
    assert.deepEqual(fixed.changes.map(c=>c.source_slug),['primenet-home']);
    assert.doesNotMatch(renderReportHtml(ctx),/123 TL/);
    if(type==='daily'){
      const coverage=buildDailyBrief(ctx).coverage.domains.find(x=>x.domain==='fwa');
      assert.equal(coverage.total,3);
      assert.equal(coverage.checked,1);
    }else assert.deepEqual(fwa.products.map(p=>p.product_key),['current']);
    if(type==='monthly'){
      const home=ctx.monthly.coverage.filter(c=>c.domain==='Ev İnterneti / FWA');
      assert.deepEqual(home.map(c=>[c.source,c.scans,c.successful]),[['kktcell-superbox',1,1],['lifecell-digital-superbox',2,1]]);
    }
  }
  const home=await report('home'),fwa=await report('fwa');
  assert.equal(home.sources.length,44);
  assert.equal(home.changes[0].source_slug,'primenet-home');
  assert.equal(fwa.sources.length,3);
  assert.deepEqual(fwa.home.products.map(p=>p.product_key),['current']);
  const upfront={name:'Peşin WiFi',speed_down_mbps:10,total_price_try:1100,price_status:'prepaid'};
  const fixedReport=renderReportHtml({...home,home:{...home.home,products:[upfront]}});
  const priceRow=fixedReport.match(/Peşin WiFi.*?<\/tr>/)?.[0]||'';
  assert.match(priceRow,/Süre yayımlanmıyor.*1\.100 TL.*peşin tutar/);
  assert.doesNotMatch(priceRow,/1 ay|aylık eşdeğer/);
  const html=renderReportHtml(fwa);
  assert.match(html,/KKTCELL FWA/);
  assert.match(html,/1\.700 TL/);
  assert.doesNotMatch(html,/123 TL|KKTCELL 4\.5G FWA/);
});
