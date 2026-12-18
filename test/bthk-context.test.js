import {test,before,beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {loadHomeInternetChanges} from '../src/home-internet.js';
import {bthkContext,bthkAnalysis} from '../src/bthk-context.js';

const db=new PGlite();
const report={key:'2026-Q4',active:[525000,475000],registered:[660000,540000],prepaidLoss:[9,11],
  arpu:[258,244],subscribers:{Netonline:31,Lifecell:22},insights:['do not forward'],url:'https://redacted.example'};
const start='2026-09-30T21:00:00Z',end='2026-12-31T22:00:00Z';
before(async()=>{await db.exec(SCHEMA_SQL)});
after(async()=>{await db.close()});
beforeEach(async()=>db.exec('TRUNCATE sources,home_internet_changes,ad_visual_items RESTART IDENTITY CASCADE'));

async function ad({page='164143610515',id='12345',variant='1',brand='KKTC Telsim',at=start,status='active'}={}){
  const key=`${page}:${id}:${variant}`;
  const data={brand,title:'Kampanya',page_id:page,ad_id:id,ad_status:status,category:'mnp',ad_text:'private metadata'};
  await db.query(`INSERT INTO ad_visual_items(ad_key,brand,category,first_seen_at,observed_at,meaning_hash,analysis_json)
     VALUES($1,$2,'mnp',$3,$3,'hash',$4)`,[key,brand,at,data]);
  await db.query(`INSERT INTO ad_visual_versions(ad_key,observed_at,event_type,analysis_json) VALUES($1,$2,'first_seen',$3)`,[key,at,data]);
}

test('BTHK timeline respects KKTC summer/winter boundaries, event versions, grouping and disabled ad sources',async()=>{
  await db.exec(`
    INSERT INTO sources(slug,name,url) VALUES('faturali','Faturalı','https://example.test/tarife');
    INSERT INTO scans(source_id,started_at,status) VALUES(1,'${start}','ok');
    INSERT INTO products(source_id,identity_base,current_name,first_seen_at,last_seen_at)
      VALUES(1,'red','Gelecek dönem','${start}','${end}');
    INSERT INTO product_versions(product_id,scan_id,captured_at,name,extras_json,product_hash)
      VALUES(1,1,'${start}','Red Junior','["Numara Taşıma Teklifleri"]','hash');
    INSERT INTO changes(source_id,product_id,scan_id,detected_at,change_type,field_name,old_value,new_value,severity)
      VALUES(1,1,1,'${start}','field_changed','Fiyat','499','679','critical'),
      (1,1,1,'${start}','field_changed','Data','10','12','high'),
      (1,null,1,'2026-12-31T21:59:59Z','added',null,null,'Numaranı Taşı 10 GB','critical'),
      (1,null,1,'${end}','added',null,null,'Sonraki çeyrek','critical');
    INSERT INTO home_internet_changes(source_slug,provider,product_name,change_type,detected_at,old_value)
      VALUES('telsim-redbox','Telsim','Red Box','removed','${start}','{"raw_text":"private metadata"}'),
      ('kktcell-superbox','KKTCELL','Görme engelliler için erişilebilirliği etkinleştirin','added','${start}',null),
      ('telsim-home','Telsim','Fiber 50','added','2026-11-06T14:00:00Z',null),
      ('telsim-home','Telsim','Eski çeyrek','added','2026-09-30T20:59:59Z',null);
    INSERT INTO ad_scan_source_policy(page_id,brand,scan_enabled) VALUES('77000','Other disabled brand',false);
  `);
  await ad();await ad({variant:'2'});await ad({page:'391015854865659',brand:'İlmet Elektronik'});
  await ad({page:'77000'});await ad({id:'76543',status:'inactive'});await ad({id:'76544',at:end});
  const result=await bthkContext(db,report);
  assert.deepEqual(result.counts,{'GSM':1,'Numara taşıma':1,'Ev İnterneti':1,'Superbox / Red Box':1,'Reklam':1});
  assert.equal(result.events.length,5);
  assert.equal(result.events[0].day,'2026-12-31');
  assert.equal(result.events.at(-1).day,'2026-10-01');
  const gsm=result.events.find(e=>e.type==='GSM');
  assert.equal(gsm.title,'Telsim · Red Junior');
  assert.match(gsm.detail,/499 TL → 679 TL/);
  assert.match(gsm.detail,/10 GB → 12 GB/);
  assert.doesNotMatch(JSON.stringify(result),/Gelecek|private metadata|İlmet|Eski çeyrek|Sonraki çeyrek|Görme engelliler/);
  assert.equal(result.truncated,false);
});

test('quarterly home history caps raw reads and visible rows without changing existing report reads',async()=>{
  await db.exec(`INSERT INTO home_internet_changes(source_slug,provider,product_name,change_type,detected_at)
    SELECT 'telsim-home','Telsim','Teklif '||i,'added','${start}' FROM generate_series(1,251) AS i`);
  const all=await loadHomeInternetChanges(db,{start,end});
  assert.equal(all.length,251);
  const result=await bthkContext(db,report);
  assert.equal(result.counts['Ev İnterneti'],250);
  assert.equal(result.events.length,20);
  assert.equal(result.truncated,true);
  assert.equal(result.partial,true);
  assert.ok(result.notes.some(s=>s.includes('250')));
  assert.equal(result.events[0].title,'Telsim · Teklif 251');
});

test('failed observation source is unavailable rather than a zero with internal diagnostics',async()=>{
  await ad();
  const pool={query(sql,args){
    if(sql.includes('home_internet_changes'))throw new Error('redacted credentials');
    return db.query(sql,args);
  }};
  const result=await bthkContext(pool,report);
  assert.equal(result.counts['Ev İnterneti'],null);
  assert.equal(result.counts.Reklam,1);
  assert.equal(result.partial,true);
  assert.doesNotMatch(JSON.stringify(result),/redacted/);
  await assert.rejects(bthkContext(pool,{key:'2026-Q5'}),/BTHK_INVALID_PERIOD/);
});

const env={OPENAI_API_KEY:'fake-key',BTHK_ANALYSIS_MODEL:'fixture'};
const analysis={summary:'Özet',strengths:['Güçlü yön'],actions:['Adım'],risks:['Risk'],priorities:['Öncelik']};
function response(result){
  const body={status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(result)}]}]};
  return new Response(JSON.stringify(body));
}
test('BTHK AI sends only numeric indicators, selected event totals and an adjacent comparison',async()=>{
  const context={events:[{title:'sensitive campaign'}],counts:{GSM:3,Reklam:null,secret:44},partial:true};
  const fetcher=async(url,request)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(request.redirect,'error');
    const body=JSON.parse(request.body),input=JSON.parse(body.input);
    assert.equal(body.model,'fixture');
    assert.equal(body.store,false);
    assert.equal(body.text.format.strict,true);
    assert.equal(input.current.active.KKTCELLSharePct,52.5);
    assert.equal(input.current.revenueSharePct.Lifecell,null);
    assert.equal(input.observedEvents.GSM,3);
    assert.equal(input.observedEvents.Reklam,null);
    assert.equal(input.previous.period,'2026-Q3');
    assert.doesNotMatch(request.body,/private|sensitive|secret|fake-key|redacted|do not forward/);
    return response({...analysis,unused:'ignored'});
  };
  assert.deepEqual(await bthkAnalysis(report,{key:'2026-Q3'},context,{env,fetcher}),analysis);
});

test('BTHK AI fails closed without a key or on upstream errors and invalid content',async()=>{
  const run=fetcher=>bthkAnalysis(report,null,null,{env,fetcher});
  await assert.rejects(bthkAnalysis(report,null,null,{env:{}}),/BTHK_AI_NOT_CONFIGURED/);
  await assert.rejects(run(async()=>{throw new Error('credentials')}),/BTHK_AI_CONNECTION_ERROR/);
  await assert.rejects(run(async()=>new Response('private',{status:429})),/BTHK_AI_RATE_LIMIT/);
  await assert.rejects(run(async()=>new Response('private',{status:403})),/BTHK_AI_AUTH_ERROR/);
  await assert.rejects(run(async()=>response({summary:'Özet'})),/BTHK_AI_INVALID_RESPONSE/);
  await assert.rejects(run(async()=>response({...analysis,summary:'<script>'})),/BTHK_AI_INVALID_RESPONSE/);
});
