import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {HOME_INTERNET_SOURCES} from '../src/home-internet.js';
import {localCloudTime,queueCloudReview,queueProviderHandoff,persistCloudCapture} from '../src/ad-cloud.js';
import {runProviderTick,getProviderStatus} from '../src/ad-provider-worker.js';
import {adLibraryUrl} from '../src/ad-library-url.js';
import {recordAdStatus} from '../src/ad-live.js';

const env={AD_CAPTURE_PROVIDER:'apify',APIFY_TOKEN:'synthetic-provider-token',APIFY_MAX_RUN_USD:'0.10',APIFY_DAILY_BUDGET_USD:'0.20'};
const jpeg=Buffer.from([255,216,255,224,0,0,255,217]);
const at=()=>new Date();
const rawAd=(id='999999',images=1)=>({pageID:'164143610515',adArchiveID:id,isActive:true,
  snapshot:{body:{text:'Ev interneti 20 Mbps'},images:Array.from({length:images},(_,i)=>({originalImageUrl:`https://scontent.fbcdn.net/${id}-${i}.jpg?signature=current`}))}});
const err=(code,other={})=>Object.assign(new Error(code),{code,...other});

async function fixture(overrides={}) {
  const db=new PGlite();await db.exec(SCHEMA_SQL);
  await queueCloudReview(db,HOME_INTERNET_SOURCES,{manual:true});
  await db.query("UPDATE ad_cloud_jobs SET status='error' WHERE brand<>'Telsim'");
  await db.query("UPDATE ad_cloud_control SET lease_owner='provider-test',lease_until=NOW()+INTERVAL '1 day' WHERE id=1");
  let clock=at(),starts=0,polls=0,fetches=0;
  const client={
    startProviderRun:async()=>{starts++;return {id:'run12345',status:'RUNNING',defaultDatasetId:'dataset12345',usageTotalUsd:0};},
    getProviderRun:async()=>{polls++;return {id:'run12345',status:'SUCCEEDED',defaultDatasetId:'dataset12345',usageTotalUsd:0.01};},
    findProviderRun:async()=>null,
    startProviderCountRun:async()=>{throw err('PROVIDER_COUNT_UNAVAILABLE');},
    readProviderSourceCount:async()=>null,
    getProviderItems:async(id,{offset})=>({items:offset?[]:[rawAd()],total:1,offset,count:offset?0:1}),
    fetchProviderImage:async()=>{fetches++;return {bytes:jpeg,mime:'image/jpeg'};},
    ...overrides
  };
  const options={env,owner:'provider-test',assertLease:async(connection,owner)=>{
    const row=(await connection.query('SELECT lease_owner,lease_until>NOW() alive FROM ad_cloud_control WHERE id=1 FOR UPDATE')).rows[0];
    if(row.lease_owner!==owner || !row.alive)throw err('CLOUD_LEASE_LOST');
  },persistCapture:persistCloudCapture,normalizeImage:async image=>image.bytes,now:()=>clock,client};
  return {db,client,options,tick:()=>runProviderTick(db,HOME_INTERNET_SOURCES,options),advance:ms=>{clock=new Date(+clock+ms);},stats:()=>({starts,polls,fetches}),
    run:async()=>(await db.query('SELECT * FROM ad_provider_runs ORDER BY job_id LIMIT 1')).rows[0],
    target:async()=>(await db.query("SELECT * FROM ad_cloud_jobs WHERE brand='Telsim' ORDER BY id LIMIT 1")).rows[0]};
}
async function toImport(f) {assert.equal((await f.tick()).status,'running');f.advance(15000);assert.equal((await f.tick()).status,'importing');}
async function toDownload(f) {await toImport(f);assert.equal((await f.tick()).status,'downloading');}

for(const [returned,total,expected] of [[10,10,'complete'],[5,10,'partial'],[5,5,'partial'],[10,null,'partial']]){
  test(`Telsim 5/10 with 16 assets: isolated recheck ${returned}/${total} stays within budget and ends ${expected}`,async()=>{
    const calls=[];
    let retry=false;
    const f=await fixture({
      startProviderRun:async source=>{
        calls.push(['detail',adLibraryUrl(source)]);
        retry=!!source.recheck_min_ads;
        return {id:retry?'retryDetail':'dailyDetail',status:'RUNNING'};
      },
      startProviderCountRun:async source=>{
        calls.push(['count',adLibraryUrl(source)]);
        return {id:retry?'retryCount':'dailyCount',status:'RUNNING'};
      },
      getProviderItems:async()=>{
        // Different IDs on the second run. The two sets of five must never be added together.
        const items=Array.from({length:retry?returned:5},(_,i)=>rawAd(String((retry?200000:100000)+i),retry?1:i?3:4));
        if(retry)items.push({pageID:'164143610515',isResultComplete:true,totalCount:returned});
        return {items,total:items.length,count:items.length,offset:0};
      },
      readProviderSourceCount:async()=>retry?total:10
    });
    try{
      const {db,options}=f;
      const tomorrow=new Date(options.now());tomorrow.setUTCHours(36,0,0,0);
      f.advance(+tomorrow-+options.now());
      const day=localCloudTime(options.now()).day;
      const handoff=()=>queueProviderHandoff(db,HOME_INTERNET_SOURCES,options.owner,{env,now:options.now()});
      const finishRun=async()=>{
        await toDownload(f);
        for(let i=0;i<15;i++){
          const result=await f.tick();
          if(['complete','partial'].includes(result.status))return result;
          f.advance(30000);
        }
        assert.fail('provider did not finish');
      };
      await db.query("UPDATE ad_cloud_jobs SET batch_key=$1 WHERE brand='Telsim'",['daily-'+day]);
      await db.query(`INSERT INTO ad_provider_runs(job_id,state,max_run_usd)
        SELECT id,'complete',0.10 FROM ad_cloud_jobs WHERE brand<>'Telsim'`);
      const first=await finishRun();
      assert.deepEqual([first.status,first.ads,first.expected_ads,first.captured],['partial',5,10,16]);
      const firstRun=async()=>(await db.query('SELECT * FROM ad_provider_runs WHERE job_id=$1',[first.job_id])).rows[0];
      const before=await firstRun();
      assert.deepEqual((await handoff()).brands,['Telsim']);
      assert.equal((await handoff()).queued,0);
      const job=(await db.query("SELECT * FROM ad_cloud_jobs WHERE batch_key LIKE 'provider-source-recheck-%'")).rows[0];
      assert.equal(job.source_json.recheck_min_ads,10);
      assert.equal(job.source_json.ad_library_url,adLibraryUrl(job.source_json));
      assert.equal(+job.available_at,+before.finished_at+900000);
      f.advance(899999);
      assert.equal((await f.tick()).status,'idle');
      f.advance(1);
      options.env={...env,APIFY_DAILY_BUDGET_USD:'0.10'};
      assert.equal((await f.tick()).status,'daily_budget');
      assert.equal(calls.length,2);
      options.env=env;
      const second=await finishRun();
      assert.equal(second.status,expected);
      assert.equal(second.ads,returned);
      assert.deepEqual(calls.map(c=>c[0]),['detail','count','detail','count']);
      assert.equal(calls[0][1],calls[1][1]);
      assert.notEqual(calls[0][1],calls[2][1]);
      assert.equal(calls[2][1],calls[3][1]);
      if(total===5)assert.ok(second.coverage_reasons.includes('recheck_count_decreased'));
      const status=await getProviderStatus(db,{env,now:options.now()});
      assert.equal(status.reserved_today_usd,0.2);
      const latest=status.runs.find(r=>r.brand==='Telsim');
      assert.equal(latest.list_matches_latest_scan,expected==='complete'?false:null);
      const previous=await db.query("SELECT DISTINCT ad_status FROM ad_live_status WHERE ad_id LIKE '1%'");
      assert.deepEqual(previous.rows,[{ad_status:expected==='complete'?'inactive':'active'}]);
      assert.equal((await handoff()).queued,0);
      assert.deepEqual(await firstRun(),before);
    }finally{await f.db.close()}
  });
}

test('excluded Xrealnet jobs stay in history without reconciliation, capture or a spend reservation',async()=>{
  let reconciles=0;
  const f=await fixture({findProviderRun:async()=>{reconciles++;return null}});
  try{
    const source={brand:'Xrealnet',page_id:'391015854865659'};
    const insert=async(batch,status)=>(await f.db.query(
      'INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,status) VALUES($1,$2,$3,$4) RETURNING id',
      [batch,source.brand,source,status])).rows[0].id;
    const id=await insert('old-ambiguous','blocked');
    await f.db.query("INSERT INTO ad_provider_runs(job_id,state,max_run_usd,next_poll_at) VALUES($1,'start_unknown',0.10,NOW()-INTERVAL '1 day')",[id]);
    await insert('old-queued','queued');
    await f.db.query("UPDATE ad_cloud_jobs SET status='error' WHERE brand='Telsim'");
    assert.equal((await f.tick()).status,'idle');
    assert.equal(reconciles,0);
    assert.equal(f.stats().starts,0);
    const status=await getProviderStatus(f.db,{env});
    assert.equal(status.starts_today,0);
    assert.ok(!status.runs.some(run=>run.brand==='Xrealnet'));
    assert.equal((await f.run()).state,'start_unknown');
    assert.equal((await f.db.query("SELECT COUNT(*)::int n FROM ad_cloud_jobs WHERE brand='Xrealnet'")).rows[0].n,2);
  }finally{await f.db.close()}
});

test('only a complete active-ad provider result retires ads absent from its result',async()=>{
  for(const complete of [true,false]){
    const f=await fixture({getProviderItems:async()=>({items:[{pageID:'164143610515',totalCount:0,isResultComplete:complete}],total:1,offset:0,count:1})});
    try{
      await recordAdStatus(f.db,{page_id:'164143610515',ad_id:'888888',ad_status:'active',observed_at:new Date(Date.now()-3600000)});
      await toDownload(f);await f.tick();
      assert.equal((await f.db.query('SELECT ad_status FROM ad_live_status')).rows[0].ad_status,complete?'inactive':'active');
    }finally{await f.db.close();}
  }
});

test('provider inactivity is applied before media downloading and is not refreshed by a delayed download',async()=>{
  const f=await fixture({getProviderItems:async()=>({items:[{...rawAd(),isActive:false}],total:1,offset:0,count:1})});
  try{
    await recordAdStatus(f.db,{page_id:'164143610515',ad_id:'999999',ad_status:'active',observed_at:new Date(Date.now()-3600000)});
    await toDownload(f);
    const observed=(await f.db.query('SELECT * FROM ad_live_status')).rows[0];assert.equal(observed.ad_status,'inactive');
    f.advance(600000);await f.tick();
    assert.deepEqual((await f.db.query('SELECT * FROM ad_live_status')).rows[0],observed);
  }finally{await f.db.close();}
});

test('missing configuration leaves jobs and budgets unchanged and status exposes no credentials',async()=>{
  const f=await fixture();
  try {
    const before=await f.target();
    assert.deepEqual(await runProviderTick(f.db,HOME_INTERNET_SOURCES,{...f.options,env:{AD_CAPTURE_PROVIDER:'apify'}}),{status:'waiting_config',reason:'PROVIDER_TOKEN_MISSING'});
    assert.deepEqual(await f.target(),before);
    const status=await getProviderStatus(f.db,{env:{AD_CAPTURE_PROVIDER:'apify'}});
    assert.equal(status.enabled,true);assert.equal(status.configured,false);assert.equal(status.starts_today,0);assert.deepEqual(status.runs,[]);
    const configured=await getProviderStatus(f.db,{env});assert.ok(!JSON.stringify(configured).includes(env.APIFY_TOKEN));
  } finally {await f.db.close();}
});

test('starts are budgeted before POST and restart polls the saved run without another paid start',async()=>{
  const f=await fixture();
  try {
    let observed;
    f.client.startProviderRun=async()=>{
      observed={budget:(await f.db.query('SELECT * FROM ad_provider_budget')).rows[0],run:await f.run()};
      return {id:'run12345',status:'RUNNING',defaultDatasetId:'dataset12345',usageTotalUsd:0};
    };
    await f.tick();assert.equal(observed.run.state,'creating');assert.equal(Number(observed.budget.reserved_usd),0.10);assert.equal(observed.budget.starts,1);
    assert.equal((await f.target()).attempts,1);
    assert.equal((await f.tick()).status,'waiting_provider');
    f.advance(15000);
    const restarted=await runProviderTick(f.db,HOME_INTERNET_SOURCES,{...f.options,client:{...f.client,startProviderRun:async()=>{throw Error('must not restart accepted run');}}});
    assert.equal(restarted.status,'importing');assert.equal((await f.target()).attempts,1);
  } finally {await f.db.close();}
});

test('ambiguous starts fence subsequent daily jobs for the same page and retain reserved budget',async()=>{
  const f=await fixture({startProviderRun:async()=>{throw err('PROVIDER_TIMEOUT',{ambiguous:true});}});
  try {
    assert.equal((await f.tick()).status,'start_unknown');
    const original=await f.target();
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json) VALUES('next-day',$1,$2::jsonb)",[original.brand,JSON.stringify(original.source_json)]);
    assert.equal((await f.tick()).status,'idle');
    const jobs=(await f.db.query("SELECT attempts,status FROM ad_cloud_jobs WHERE brand='Telsim' ORDER BY id")).rows;
    assert.deepEqual(jobs,[{attempts:1,status:'blocked'},{attempts:0,status:'queued'}]);
    const status=await getProviderStatus(f.db,{env});assert.equal(status.reserved_today_usd,0.10);assert.equal(status.starts_today,1);
    assert.equal(status.runs[0].state,'start_unknown');
  } finally {await f.db.close();}
});

test('a persisted creation fence is never automatically repeated after process interruption',async()=>{
  const f=await fixture();
  try {
    await f.tick();await f.db.query("UPDATE ad_provider_runs SET state='creating',run_id=NULL,dataset_id=NULL");
    assert.equal((await f.tick()).status,'start_unknown');assert.equal(f.stats().starts,1);
  } finally {await f.db.close();}
});

test('an old ambiguous Broadmax start does not consume the next independent daily check',async()=>{
  const f=await fixture();
  try{
    const today=new Date(),old=new Date(+today-32*86400000);
    const source=(await f.db.query("SELECT source_json FROM ad_cloud_jobs WHERE brand='Broadmax'")).rows[0].source_json;
    await f.db.query("UPDATE ad_cloud_jobs SET status='error'");
    const original=(await f.db.query(`INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,status,created_at,attempts)
      VALUES('old-ambiguous','Broadmax',$1,'blocked',$2,1) RETURNING id`,[source,old])).rows[0];
    await f.db.query(`INSERT INTO ad_provider_runs(job_id,state,max_run_usd,created_at,updated_at,next_poll_at,last_error)
      VALUES($1,'start_unknown',0.1,$2,$2,$3,'PROVIDER_UNAVAILABLE')`,[original.id,old,new Date(+today+3600000)]);
    await f.db.query(`INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,created_at)
      VALUES('daily-old-ticket','Broadmax',$1,$2)`,[source,old]);
    await f.db.query("UPDATE ad_cloud_control SET scheduled_day=$1",[localCloudTime(today).day]);
    const daily=await queueCloudReview(f.db,HOME_INTERNET_SOURCES,{now:today,env});
    assert.equal(daily.queued,1);
    await f.db.query("UPDATE ad_cloud_jobs SET status='error' WHERE brand<>'Broadmax'");
    f.advance(60000); // The worker observes jobs after their database available_at.
    assert.equal((await f.tick()).status,'idle');
    assert.equal(f.stats().starts,0);
    await f.db.query('UPDATE ad_provider_runs SET next_poll_at=$1 WHERE job_id=$2',[today,original.id]);
    f.client.findProviderRun=async()=>{throw err('PROVIDER_MATCH_CONFLICT');};
    assert.equal((await f.tick()).reason,'PROVIDER_MATCH_CONFLICT');
    assert.equal((await f.tick()).status,'idle');
    await f.db.query('UPDATE ad_provider_runs SET next_poll_at=$1 WHERE job_id=$2',[today,original.id]);
    f.client.findProviderRun=async()=>null;
    assert.equal((await f.tick()).reason,'PROVIDER_MATCH_UNCONFIRMED');
    assert.ok((await f.db.query('SELECT reconciled_at FROM ad_provider_runs WHERE job_id=$1',[original.id])).rows[0].reconciled_at);
    const fresh=await f.tick();
    assert.equal(fresh.status,'running');
    assert.equal((await f.db.query('SELECT batch_key FROM ad_cloud_jobs WHERE id=$1',[fresh.job_id])).rows[0].batch_key,daily.batch_key);
    assert.equal((await f.db.query("SELECT status FROM ad_cloud_jobs WHERE batch_key='daily-old-ticket'")).rows[0].status,'skipped');
    assert.equal((await f.db.query('SELECT state FROM ad_provider_runs WHERE job_id=$1',[original.id])).rows[0].state,'start_unknown');
    assert.equal((await f.tick()).status,'waiting_provider');
    assert.equal(f.stats().starts,1);
    assert.equal((await queueCloudReview(f.db,HOME_INTERNET_SOURCES,{now:today,env})).queued,0);
  }finally{await f.db.close();}
});

test('read-only reconciliation resumes a known old run without another start, spend or fresh observation',async()=>{
  let starts=0,reads=0;
  const f=await fixture({startProviderRun:async()=>{starts++;throw err('PROVIDER_TIMEOUT',{ambiguous:true});},
    findProviderRun:async()=>{reads++;return {id:'found12345',status:'SUCCEEDED',defaultDatasetId:'dataset12345',usageTotalUsd:0.01};}});
  try{
    await f.tick();const original=await f.run(),budget=(await f.db.query('SELECT * FROM ad_provider_budget')).rows;
    f.advance(86400000);
    const recovered=await f.tick();assert.equal(recovered.operation,'reconcile');assert.equal(recovered.status,'importing');assert.equal(recovered.recovered,true);
    assert.equal(starts,1);assert.equal(reads,1);assert.deepEqual((await f.db.query('SELECT * FROM ad_provider_budget')).rows,budget);
    assert.equal(+(await f.run()).created_at,+original.created_at);
    await f.tick();await f.tick();assert.equal((await f.run()).state,'partial');
    assert.equal(+(await f.db.query('SELECT checked_at FROM ad_live_status')).rows[0].checked_at,+original.created_at);
    assert.equal(starts,1);
  }finally{await f.db.close();}
});

test('unconfirmed reconciliation keeps the fence and budget, and obeys daily and supplier read backoff',async()=>{
  let reads=0;
  const f=await fixture({startProviderRun:async()=>{throw err('PROVIDER_TIMEOUT',{ambiguous:true});},findProviderRun:async()=>{reads++;return null;}});
  try{
    await f.tick();f.advance(300000);let result=await f.tick();assert.equal(result.reason,'PROVIDER_MATCH_UNCONFIRMED');
    assert.equal((await f.tick()).status,'idle');assert.equal(reads,1);assert.equal((await f.run()).state,'start_unknown');
    f.advance(86400000);f.client.findProviderRun=async()=>{reads++;throw err('PROVIDER_RATE_LIMITED',{http_status:429,retry_after_ms:172800000});};
    result=await f.tick();assert.equal(result.operation,'reconcile');assert.equal(result.http_status,429);
    f.advance(86400000);assert.equal((await f.tick()).status,'idle');assert.equal(reads,2);
    assert.equal((await f.db.query('SELECT starts FROM ad_provider_budget')).rows[0].starts,1);
  }finally{await f.db.close();}
});

test('budget-blocked new starts cannot starve reconciliation of an already-paid run',async()=>{
  let reads=0;
  const f=await fixture({startProviderRun:async()=>{throw err('PROVIDER_TIMEOUT',{ambiguous:true});},
    findProviderRun:async()=>{reads++;return {id:'found12345',status:'SUCCEEDED',defaultDatasetId:'dataset12345',usageTotalUsd:0.01};}});
  try{
    await f.tick();
    await f.db.query("UPDATE ad_cloud_jobs SET status='queued' WHERE brand='Broadmax'");
    await f.db.query('UPDATE ad_provider_budget SET reserved_usd=$1',[env.APIFY_DAILY_BUDGET_USD]);
    f.advance(300000);
    const result=await f.tick();assert.equal(result.operation,'reconcile');assert.equal(result.status,'importing');assert.equal(reads,1);
    assert.deepEqual((await f.db.query("SELECT attempts,status FROM ad_cloud_jobs WHERE brand='Broadmax'")).rows[0],{attempts:0,status:'queued'});
    assert.equal(Number((await f.db.query('SELECT reserved_usd FROM ad_provider_budget')).rows[0].reserved_usd),0.2);
  }finally{await f.db.close();}
});

test('complete nonempty provider results expose successful jobs rather than unconditional partial status',async()=>{
  const f=await fixture({getProviderItems:async()=>({items:[{...rawAd(),totalCount:1,isResultComplete:true}],offset:0,count:1,total:1})});
  try{await toDownload(f);assert.equal((await f.tick()).status,'complete');assert.equal((await f.target()).status,'ok');}
  finally{await f.db.close();}
});

test('rejected paid starts report safe HTTP diagnostics, retain budget reservations and are not retried',async()=>{
  let starts=0;
  const f=await fixture({startProviderRun:async()=>{starts++;throw err('PROVIDER_PAYMENT_REQUIRED',{
    http_status:402,error_category:'unsafe '+env.APIFY_TOKEN,response:{body:env.APIFY_TOKEN},url:'https://example.test/?token='+env.APIFY_TOKEN
  });}});
  try {
    const outcome=await f.tick();
    assert.equal(outcome.status,'error');assert.equal(outcome.reason,'PROVIDER_PAYMENT_REQUIRED');
    assert.equal(outcome.http_status,402);assert.equal(outcome.error_category,'payment');assert.equal(outcome.operation,'start');
    assert.equal((await f.target()).note.includes('HTTP 402'),true);assert.equal((await f.run()).last_error,'PROVIDER_PAYMENT_REQUIRED');
    assert.equal(JSON.stringify(outcome).includes(env.APIFY_TOKEN),false);assert.equal(JSON.stringify(await f.target()).includes(env.APIFY_TOKEN),false);
    assert.equal((await f.tick()).status,'idle');assert.equal(starts,1);
    const budget=(await f.db.query('SELECT reserved_usd,starts FROM ad_provider_budget')).rows[0];
    assert.equal(Number(budget.reserved_usd),0.10);assert.equal(budget.starts,1);assert.equal((await f.target()).attempts,1);
  } finally {await f.db.close();}
});

test('unavailable create diagnostics preserve the ambiguous creation fence and reserved budget',async()=>{
  let starts=0;
  const f=await fixture({startProviderRun:async()=>{starts++;throw err('PROVIDER_UNAVAILABLE',{http_status:503,ambiguous:true});}});
  try {
    const outcome=await f.tick();
    assert.equal(outcome.status,'start_unknown');assert.equal(outcome.http_status,503);assert.equal(outcome.error_category,'unavailable');assert.equal(outcome.operation,'start');
    const original=await f.target();assert.match(original.note,/HTTP 503/);assert.equal(original.status,'blocked');
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json) VALUES('next-day-http',$1,$2::jsonb)",[original.brand,JSON.stringify(original.source_json)]);
    assert.equal((await f.tick()).status,'idle');assert.equal(starts,1);
    const next=(await f.db.query("SELECT attempts,status FROM ad_cloud_jobs WHERE batch_key='next-day-http'")).rows[0];
    assert.deepEqual(next,{attempts:0,status:'queued'});
    assert.equal(Number((await f.db.query('SELECT reserved_usd FROM ad_provider_budget')).rows[0].reserved_usd),0.10);
  } finally {await f.db.close();}
});

test('poll diagnostics preserve three bounded read attempts without restarting a paid run',async()=>{
  let polls=0;
  const f=await fixture({getProviderRun:async()=>{polls++;throw err('PROVIDER_UNAVAILABLE',{http_status:503});}});
  try {
    assert.equal((await f.tick()).status,'running');f.advance(15000);
    for(const delay of [60000,120000]) {
      const outcome=await f.tick();assert.equal(outcome.status,'waiting_provider');assert.equal(outcome.http_status,503);
      assert.equal(outcome.error_category,'unavailable');assert.equal(outcome.operation,'poll');f.advance(delay);
    }
    const final=await f.tick();assert.equal(final.status,'error');assert.equal(final.http_status,503);assert.equal(final.operation,'poll');
    assert.equal(polls,3);assert.equal(f.stats().starts,1);assert.equal((await f.tick()).status,'idle');assert.equal(polls,3);
    assert.equal((await f.target()).attempts,1);
  } finally {await f.db.close();}
});

test('all creatives across paginated rows are preserved and duplicate rows do not inflate captures',async()=>{
  const f=await fixture({getProviderItems:async(id,{offset})=>offset===0 ? {items:[rawAd('999999',5)],total:2,offset:0,count:1} : {items:[rawAd('999999',5)],total:2,offset:1,count:1}});
  try {
    await toImport(f);assert.equal((await f.tick()).status,'importing');
    assert.equal((await f.run()).dataset_offset,1);
    assert.equal((await f.tick()).status,'downloading');
    const first=await f.tick();assert.equal(first.captured,3);assert.equal(first.pending,2);
    const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.ads,1);assert.equal(final.assets,5);assert.equal(final.captured,5);
    assert.equal((await f.target()).captured,5);
    assert.equal((await f.db.query('SELECT count(*)::int n FROM ad_cloud_candidates')).rows[0].n,5);
    assert.equal((await f.db.query('SELECT count(*)::int n FROM ad_visual_evidence')).rows[0].n,1);
    assert.equal((await f.run()).rows_imported,2);
    const status=await getProviderStatus(f.db,{env});assert.equal(status.runs[0].coverage_complete,false);assert.equal(status.runs[0].source_exhausted,true);
  } finally {await f.db.close();}
});

test('metadata page and cursor roll back together when the lease is lost',async()=>{
  const f=await fixture();
  try {
    await toImport(f);
    f.client.getProviderItems=async()=>{
      await f.db.query("UPDATE ad_cloud_control SET lease_owner='replacement'");
      return {items:[rawAd()],offset:0,total:1,count:1};
    };
    await assert.rejects(f.tick(),/CLOUD_LEASE_LOST/);
    assert.equal((await f.run()).dataset_offset,0);
    assert.equal((await f.db.query('SELECT count(*)::int n FROM ad_provider_assets')).rows[0].n,0);
  } finally {await f.db.close();}
});

test('sticky incomplete summaries and missing assets cannot become complete or no_ads',async()=>{
  const f=await fixture({getProviderItems:async(id,{offset})=>offset===0 ?
    {items:[{totalCount:1,isResultComplete:false}],offset,total:3,count:1} :
    {items:[{totalCount:1,isResultComplete:true},{...rawAd(),snapshot:{body:'Ev interneti'}}],offset,total:3,count:2}});
  try {
    await toImport(f);await f.tick();await f.tick();
    const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.missing,1);assert.equal(final.captured,0);
    assert.equal((await f.run()).coverage_denied,true);assert.equal((await f.run()).coverage_complete,false);
    assert.equal((await f.target()).status,'partial');assert.equal(f.stats().fetches,0);
  } finally {await f.db.close();}
});

test('zero ads requires an explicit complete supplier result, not an empty dataset',async()=>{
  const f=await fixture({getProviderItems:async()=>({items:[],total:0,count:0,offset:0})});
  try {
    await toDownload(f);assert.equal((await f.tick()).status,'partial');assert.equal((await f.target()).status,'partial');
    await f.db.query("UPDATE ad_provider_runs SET state='importing',source_exhausted=FALSE,dataset_offset=0");
    f.client.getProviderItems=async()=>({items:[{pageID:'164143610515',totalCount:0,isResultComplete:true}],total:1,count:1,offset:0});
    await f.tick();assert.equal((await f.tick()).status,'complete');assert.equal((await f.target()).status,'no_ads');
  } finally {await f.db.close();}
});

test('an individual complete flag without the source ad count remains partial',async()=>{
  const f=await fixture({getProviderItems:async()=>({items:[{...rawAd(),isResultComplete:true}],offset:0,total:1,count:1})});
  try {
    await toDownload(f);
    const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.captured,1);
    assert.equal((await f.run()).expected_ads,null);assert.equal((await f.run()).coverage_complete,false);
    assert.equal((await getProviderStatus(f.db,{env})).runs[0].coverage_complete,false);
  } finally {await f.db.close();}
});

test('scoped final summary accepts an exact total or explicit coverage across pages and rejects lower bounds',async()=>{
  const pageID='164143610515';
  for(const [summary,expected] of [[{pageID,expected_ads:1},1],[{pageID,coverage_complete:true},1],
    [{pageID,totalCount:1,isResultComplete:true,totalCountIsMinimum:true},null],
    [{pageID,expected_ads:1,totalCount:2,coverage_complete:true},null],[{coverage_complete:true},null]]){
    const f=await fixture({getProviderItems:async(id,{offset})=>offset===0?{items:[summary],offset,count:1,total:3}:
      {items:[rawAd(),rawAd()],offset,count:2,total:3}});
    try{
      await toImport(f);await f.tick();await f.tick();
      const final=await f.tick();assert.equal(final.status,expected===null?'partial':'complete');
      assert.equal(final.expected_ads,expected);assert.equal(final.ads,1);
    }finally{await f.db.close();}
  }
});

test('latest scan equality compares all distinct published active IDs and stays unknown for partial, stale or newer queued checks',async()=>{
  const f=await fixture({getProviderItems:async()=>({items:[{...rawAd(),totalCount:1,isResultComplete:true}],total:1,offset:0,count:1})});
  try{
    await toDownload(f);await f.tick();
    const page='164143610515',now=f.options.now(),run=await f.run();
    const match=async(at=now)=>(await getProviderStatus(f.db,{env,now:at})).runs[0].list_matches_latest_scan;
    assert.equal(await match(),false); // Captured media is still waiting for publication.
    const publish=async(ad_id,variant)=>f.db.query(`INSERT INTO ad_visual_items(ad_key,brand,category,first_seen_at,observed_at,meaning_hash,analysis_json)
      VALUES($1,'Telsim','gsm',$2,$2,'seed',$3)`,[[page,ad_id,variant].join(':'),now,{page_id:page,ad_id,ad_status:'active'}]);
    await publish('888888','1');assert.equal(await match(),false); // Same count, different ID.
    await f.db.query('DELETE FROM ad_visual_items');
    await publish('999999','1');await publish('999999','2');assert.equal(await match(),true);
    assert.equal(await match(new Date(+now+31*3600000)),null);
    await f.db.query("UPDATE ad_provider_runs SET state='partial',coverage_complete=FALSE WHERE job_id=$1",[run.job_id]);
    assert.equal(await match(),null);
    await f.db.query("UPDATE ad_provider_runs SET state='complete',coverage_complete=TRUE WHERE job_id=$1",[run.job_id]);
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,created_at) VALUES('next','Telsim',$1,$2)",[{page_id:page},now]);
    assert.equal(await match(),null);
  }finally{await f.db.close();}
});

test('a capped independent count can confirm a positive scan only when distinct ad IDs match',async()=>{
  for(const expected of [1,2,null]){
    const caps=[];
    const f=await fixture({
      startProviderRun:async(_,options)=>{caps.push(options.maxUsd);return {id:'run12345',status:'RUNNING',defaultDatasetId:'dataset12345'};},
      startProviderCountRun:async(source,options)=>{assert.equal(source.page_id,'164143610515');caps.push(options.maxUsd);return {id:'count12345',status:'RUNNING',defaultDatasetId:'countData123',usageTotalUsd:0};},
      getProviderRun:async id=>({id,status:'SUCCEEDED',defaultDatasetId:id==='count12345'?'countData123':'dataset12345',usageTotalUsd:0.001}),
      readProviderSourceCount:async()=>expected,
      getProviderItems:async()=>({items:[rawAd('999999',4),rawAd('999999',4)],count:2,offset:0,total:2})
    });
    try{
      await toDownload(f);
      assert.equal((await f.tick()).status,'verifying_count');f.advance(15000);
      assert.equal((await f.tick()).count_state,'importing');
      const checked=await f.tick();
      assert.equal((await f.run()).state,'downloading');
      if(checked.status==='verifying_count')assert.equal((await f.tick()).status,'downloading');
      else assert.equal(checked.status,'downloading');
      const last=await f.tick();
      assert.equal(last.status,expected===1?'complete':'partial');
      assert.equal(last.ads,1);assert.equal(last.assets,4);
      assert.deepEqual(caps,[0.08,0.02]);
      const budget=(await f.db.query('SELECT * FROM ad_provider_budget')).rows[0];
      assert.equal(Number(budget.reserved_usd),0.10);assert.equal(budget.starts,2);
    }finally{await f.db.close();}
  }
});

test('a crash after reserving a count, or an explicitly incomplete source, cannot issue a count POST',async()=>{
  let calls=0;
  const f=await fixture({startProviderCountRun:async()=>{calls++;return {id:'count12345',status:'RUNNING'};}});
  try{
    await toDownload(f);
    await f.db.query('UPDATE ad_provider_runs SET count_attempted=TRUE');
    assert.equal((await f.tick()).status,'partial');
    assert.equal((await f.run()).count_state,'start_unknown');
    await f.db.query("UPDATE ad_provider_runs SET state='downloading',count_attempted=FALSE,count_state=NULL,coverage_denied=TRUE");
    assert.equal((await f.tick()).status,'partial');
    assert.equal((await f.run()).count_attempted,false);
    assert.equal(calls,0);
  }finally{await f.db.close();}
});

test('an accepted count run resumes across restarts and transient dataset errors without another POST',async()=>{
  let starts=0,reads=0;
  const f=await fixture({
    startProviderCountRun:async()=>{starts++;return {id:'count12345',status:'RUNNING',defaultDatasetId:'countData123',usageTotalUsd:0};},
    getProviderRun:async id=>({id,status:'SUCCEEDED',defaultDatasetId:id==='count12345'?'countData123':'dataset12345',usageTotalUsd:0.001}),
    readProviderSourceCount:async(source,run)=>{
      assert.equal(run.id,'count12345');assert.equal(run.defaultDatasetId,'countData123');
      if(++reads===1)throw err('PROVIDER_CONNECTION_FAILED');
      return 1;
    }
  });
  try{
    await recordAdStatus(f.db,{page_id:'164143610515',ad_id:'888888',ad_status:'active',observed_at:new Date(Date.now()-3600000)});
    await toDownload(f);
    assert.equal((await f.tick()).status,'verifying_count');
    assert.equal((await f.run()).count_run_id,'count12345');
    assert.equal((await f.run()).state,'downloading');
    f.advance(15000);
    assert.equal((await runProviderTick(f.db,HOME_INTERNET_SOURCES,{...f.options,client:{...f.client,
      startProviderCountRun:async()=>{throw Error('must not repeat accepted count POST');}}})).count_state,'importing');
    assert.equal((await f.tick()).status,'verifying_count');
    assert.equal((await f.run()).count_poll_attempts,1);
    assert.equal((await f.tick()).status,'waiting_provider');assert.equal(reads,1);
    assert.equal((await f.db.query("SELECT ad_status FROM ad_live_status WHERE ad_id='888888'")).rows[0].ad_status,'active');
    f.advance(60000);assert.equal((await f.tick()).count_state,'complete');
    assert.equal((await f.run()).state,'downloading');
    assert.equal((await f.tick()).status,'complete');assert.equal(starts,1);assert.equal(reads,2);
    assert.equal((await f.db.query("SELECT ad_status FROM ad_live_status WHERE ad_id='888888'")).rows[0].ad_status,'inactive');
    const budget=(await f.db.query('SELECT * FROM ad_provider_budget')).rows[0];
    assert.equal(Number(budget.reserved_usd),0.10);assert.equal(budget.starts,2);
  }finally{await f.db.close();}
});

test('count caps, missing usage, failed runs and ambiguous starts fail closed without retiring absent ads',async()=>{
  for(const scenario of ['cap','usage_missing','failed','ambiguous']){
    let starts=0,reads=0;
    const f=await fixture({
      startProviderCountRun:async()=>{starts++;if(scenario==='ambiguous')throw err('PROVIDER_TIMEOUT',{ambiguous:true});return {id:'count12345',status:'RUNNING',defaultDatasetId:'countData123',usageTotalUsd:0};},
      getProviderRun:async id=>({id,status:id==='count12345'&&scenario==='failed'?'TIMED-OUT':'SUCCEEDED',
        defaultDatasetId:id==='count12345'?'countData123':'dataset12345',usageTotalUsd:id!=='count12345'?0.001:scenario==='cap'?0.02:scenario==='usage_missing'?null:0.001}),
      readProviderSourceCount:async()=>{reads++;return 1;}
    });
    try{
      await recordAdStatus(f.db,{page_id:'164143610515',ad_id:'888888',ad_status:'active',observed_at:new Date(Date.now()-3600000)});
      await toDownload(f);let result=await f.tick();
      if(scenario!=='ambiguous'){assert.equal(result.status,'verifying_count');f.advance(15000);result=await f.tick();}
      assert.equal(result.status,'partial');assert.equal((await f.run()).coverage_complete,false);
      assert.equal((await f.run()).count_state,scenario==='ambiguous'?'start_unknown':'error');
      assert.equal((await f.db.query("SELECT ad_status FROM ad_live_status WHERE ad_id='888888'")).rows[0].ad_status,'active');
      await f.tick();assert.equal(starts,1);assert.equal(reads,0);
    }finally{await f.db.close();}
  }
});

test('count reads stop after bounded failures and a long Retry-After expires locally without an early retry',async()=>{
  for(const rateLimited of [false,true]){
    let reads=0;
    const f=await fixture({
      startProviderCountRun:async()=>({id:'count12345',status:'RUNNING',defaultDatasetId:'countData123',usageTotalUsd:0}),
      getProviderRun:async id=>{
        if(id!=='count12345')return {id,status:'SUCCEEDED',defaultDatasetId:'dataset12345',usageTotalUsd:0.001};
        reads++;throw rateLimited?err('PROVIDER_RATE_LIMITED',{http_status:429,retry_after_ms:172800000}):err('PROVIDER_CONNECTION_FAILED');
      }
    });
    try{
      await toDownload(f);await f.tick();f.advance(15000);await f.tick();
      assert.equal(reads,1);assert.equal((await f.run()).state,'downloading');
      if(rateLimited){f.advance(2*3600000+1);assert.equal((await f.tick()).status,'partial');assert.equal(reads,1);assert.equal((await f.run()).count_last_error,'PROVIDER_COUNT_TIMEOUT');}
      else {f.advance(60000);await f.tick();f.advance(120000);assert.equal((await f.tick()).status,'partial');assert.equal(reads,3);}
    }finally{await f.db.close();}
  }
});

test('detail and count starts share the configured timezone budget day and remain in one reservation',async()=>{
  const f=await fixture({startProviderCountRun:async()=>({id:'count12345',status:'RUNNING',defaultDatasetId:'countData123',usageTotalUsd:0})});
  try{
    await f.db.query("UPDATE ad_lifecycle_policy SET timezone='UTC' WHERE id=1");
    const today=new Date();let clock=Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),today.getUTCDate()+1,23,30);
    f.options.now=()=>new Date(clock);
    assert.equal((await f.tick()).status,'running');clock+=15000;
    assert.equal((await f.tick()).status,'importing');assert.equal((await f.tick()).status,'downloading');
    assert.equal((await f.tick()).status,'verifying_count');
    const expected=new Date(clock).toISOString().slice(0,10),run=await f.run();
    assert.equal(run.budget_day,expected);
    const budget=(await f.db.query('SELECT * FROM ad_provider_budget')).rows[0];
    assert.equal(budget.day,expected);assert.equal(budget.starts,2);assert.equal(Number(budget.reserved_usd),0.1);
    assert.equal((await getProviderStatus(f.db,{env,now:new Date(clock)})).starts_today,2);
  }finally{await f.db.close();}
});

test('failed provider runs still import their available partial dataset and preserve video previews',async()=>{
  const f=await fixture({getProviderRun:async()=>({id:'run12345',status:'TIMED-OUT',defaultDatasetId:'dataset12345',usageTotalUsd:0.04}),
    getProviderItems:async()=>({items:[{...rawAd(),isResultComplete:true,totalCount:1,snapshot:{body:'Ev interneti',videos:[{videoPreviewImageUrl:'https://scontent.fbcdn.net/preview.jpg'}]}}],total:1,count:1,offset:0})});
  try {
    await toDownload(f);assert.equal((await f.tick()).status,'partial');
    const run=await f.run();assert.equal(run.coverage_denied,true);assert.equal(run.last_error,'PROVIDER_RUN_TIMED_OUT');
    const candidate=(await f.db.query('SELECT payload FROM ad_cloud_candidates')).rows[0].payload;
    assert.equal(candidate.has_video,true);assert.equal(candidate.media_kind,'video_preview');assert.equal(candidate.images.length,1);
  } finally {await f.db.close();}
});

test('a failed later dataset read retains and downloads earlier imported assets',async()=>{
  const f=await fixture({getProviderItems:async(id,{offset})=>{
    if(offset)throw err('PROVIDER_AUTH_FAILED',{http_status:401});
    return {items:[rawAd()],offset:0,total:2,count:1};
  }});
  try {
    await toImport(f);await f.tick();assert.equal((await f.run()).dataset_offset,1);
    assert.equal((await f.tick()).status,'downloading');
    const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.captured,1);
    const run=await f.run();assert.equal(run.dataset_offset,1);assert.equal(run.source_exhausted,false);assert.equal(run.coverage_denied,true);
  } finally {await f.db.close();}
});

test('media Retry-After pauses the source and retry attempts survive a replacement worker',async()=>{
  let calls=0;
  const f=await fixture({fetchProviderImage:async()=>{calls++;if(calls===1)throw err('MEDIA_RATE_LIMITED',{http_status:429,retry_after_ms:172800000});return {bytes:jpeg,mime:'image/jpeg'};}});
  try {
    await toDownload(f);assert.equal((await f.tick()).pending,1);
    assert.equal((await f.tick()).status,'waiting_provider');assert.equal(calls,1);
    const row=(await f.db.query('SELECT attempts,available_at FROM ad_provider_assets')).rows[0];assert.equal(row.attempts,1);
    f.advance(172800001);
    assert.equal((await runProviderTick(f.db,HOME_INTERNET_SOURCES,{...f.options})).captured,1);assert.equal(calls,2);
    assert.equal((await f.db.query('SELECT attempts FROM ad_provider_assets')).rows[0].attempts,2);
  } finally {await f.db.close();}
});

test('media throttling backs off across restarts without repeating actor calls and resumes one image at a time',async()=>{
  let calls=0;
  const f=await fixture({
    getProviderItems:async()=>({items:[{...rawAd('999999',3),isResultComplete:true,totalCount:1}],total:1,count:1,offset:0}),
    fetchProviderImage:async()=>{
      calls++;
      if(calls<=4)throw err('MEDIA_RATE_LIMITED',{http_status:429,retry_after_ms:calls===2?180000:1000});
      return {bytes:jpeg,mime:'image/jpeg'};
    }
  });
  try{
    await toDownload(f);
    const budget=async()=>(await f.db.query('SELECT * FROM ad_provider_budget')).rows;
    const original=await budget(),observation=(await f.run()).created_at;
    for(const [index,delay] of [60000,180000,240000,480000].entries()){
      const paused=await f.tick();
      assert.equal(paused.pending,3);assert.equal(paused.http_status,429);
      const now=f.options.now();
      assert.equal(+(await f.run()).next_poll_at,+now+delay);
      f.advance(delay-1);
      assert.equal((await f.tick()).status,'waiting_provider');assert.equal(calls,index+1);
      f.advance(1);
    }
    for(const count of [1,2]){
      const resumed=await runProviderTick(f.db,HOME_INTERNET_SOURCES,{...f.options});
      assert.equal(resumed.captured,count);assert.equal(resumed.pending,3-count);
      f.advance(59999);assert.equal((await f.tick()).status,'waiting_provider');f.advance(1);
    }
    assert.equal((await f.tick()).status,'complete');assert.equal(calls,7);
    assert.equal((await f.run()).last_error,null);
    assert.equal((await f.db.query('SELECT MAX(attempts) n FROM ad_provider_assets')).rows[0].n,5);
    assert.deepEqual((await f.db.query('SELECT checked_at FROM ad_live_status')).rows[0].checked_at,observation);
    assert.deepEqual(await budget(),original);assert.equal(f.stats().starts,1);assert.equal(f.stats().polls,1);
  }finally{await f.db.close();}
});

test('persistent media throttling has a hard stop, leaves coverage partial and never restarts the actor',async()=>{
  let calls=0;
  const f=await fixture({
    getProviderItems:async()=>({items:[{...rawAd(),isResultComplete:true,totalCount:1}],total:1,count:1,offset:0}),
    fetchProviderImage:async()=>{calls++;throw err('MEDIA_RATE_LIMITED',{http_status:429});}
  });
  try{
    await toDownload(f);
    for(const delay of [60000,120000,240000,480000]){
      assert.equal((await f.tick()).pending,1);f.advance(delay);
    }
    const result=await f.tick();
    assert.equal(result.status,'partial');assert.equal(result.errors,1);assert.equal(result.coverage_complete,false);
    assert.ok(result.coverage_reasons.includes('media_missing'));
    assert.equal((await f.run()).last_error,'MEDIA_RATE_LIMITED');
    f.advance(86400000);assert.equal((await f.tick()).status,'idle');
    assert.equal(calls,5);assert.equal(f.stats().starts,1);
  }finally{await f.db.close();}
});

test('media access denial stops further asset requests while decode errors become visible errors',async()=>{
  let calls=0;
  const f=await fixture({getProviderItems:async()=>({items:[rawAd('999999',3)],total:1,count:1,offset:0}),fetchProviderImage:async()=>{calls++;throw err('MEDIA_AUTH_FAILED',{http_status:403});}});
  try {
    await toDownload(f);const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.errors,3);assert.equal(calls,1);
    await f.db.query("UPDATE ad_provider_runs SET state='downloading'");
    await f.db.query("UPDATE ad_provider_assets SET status='pending',attempts=0,available_at=NOW()");
    f.client.fetchProviderImage=async()=>({bytes:jpeg,mime:'image/jpeg'});
    f.options.normalizeImage=async()=>{throw err('PROVIDER_IMAGE_INVALID');};
    const invalid=await f.tick();assert.equal(invalid.errors,3);assert.equal(invalid.pending,0);
    assert.equal((await f.db.query('SELECT MAX(attempts)::int n FROM ad_provider_assets')).rows[0].n,1);
  } finally {await f.db.close();}
});

test('budget exhaustion does not create a provider run or consume source attempts',async()=>{
  const f=await fixture();
  try {
    f.options.env={...env,APIFY_DAILY_BUDGET_USD:'0.10'};
    await toDownload(f);await f.tick();
    const original=await f.target();
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json) VALUES('second-batch',$1,$2::jsonb)",[original.brand,JSON.stringify(original.source_json)]);
    assert.equal((await f.tick()).status,'daily_budget');assert.equal(f.stats().starts,1);
    const next=(await f.db.query("SELECT attempts,status FROM ad_cloud_jobs WHERE batch_key='second-batch'")).rows[0];assert.deepEqual(next,{attempts:0,status:'queued'});
  } finally {await f.db.close();}
});

test('a long dataset Retry-After ends a stalled import locally while healthy large imports continue',async()=>{
  let calls=0;
  const f=await fixture({getProviderItems:async(id,{offset})=>{
    calls++;
    if(offset)throw err('PROVIDER_RATE_LIMITED',{http_status:429,retry_after_ms:172800000});
    return {items:[rawAd()],offset:0,total:2,count:1};
  }});
  try {
    await toImport(f);await f.tick();
    // Successful import progress may continue beyond the external run's age window.
    await f.db.query("UPDATE ad_provider_runs SET created_at=created_at-INTERVAL '3 hours'");
    assert.equal((await f.tick()).status,'waiting_provider');assert.equal(calls,2);
    assert.equal((await f.run()).state,'importing');
    f.advance(2*3600000+1);
    assert.equal((await f.tick()).status,'downloading');assert.equal(calls,2);
    const final=await f.tick();assert.equal(final.captured,1);assert.equal(final.status,'partial');
    assert.equal((await f.run()).last_error,'PROVIDER_IMPORT_TIMEOUT');
  } finally {await f.db.close();}
});

test('a second source progresses during a media pause without another run for the paused page',async()=>{
  let mediaCalls=0;
  const f=await fixture();
  try {
    const second=(await f.db.query("SELECT * FROM ad_cloud_jobs WHERE brand='Cypking' LIMIT 1")).rows[0];assert.ok(second.source_json.page_id);
    f.client.startProviderRun=async source=>({id:source.brand==='Telsim'?'runTelsim':'runCypking',status:'RUNNING',defaultDatasetId:source.brand==='Telsim'?'dataTelsim':'dataCypking',usageTotalUsd:0});
    f.client.getProviderRun=async id=>({id,status:'SUCCEEDED',defaultDatasetId:id==='runTelsim'?'dataTelsim':'dataCypking',usageTotalUsd:0.01});
    f.client.getProviderItems=async id=>({items:[id==='dataTelsim'?rawAd():{...rawAd('888888'),pageID:second.source_json.page_id}],offset:0,total:1,count:1});
    f.client.fetchProviderImage=async asset=>{mediaCalls++;if(asset.urls[0].includes('999999'))throw err('MEDIA_RATE_LIMITED',{http_status:429,retry_after_ms:172800000});return {bytes:jpeg,mime:'image/jpeg'};};
    await toDownload(f);assert.equal((await f.tick()).pending,1);assert.equal(mediaCalls,1);
    const first=await f.target();
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json) VALUES('paused-repeat',$1,$2::jsonb)",[first.brand,JSON.stringify(first.source_json)]);
    await f.db.query("UPDATE ad_cloud_jobs SET status='queued' WHERE id=$1",[second.id]);
    const started=await f.tick();assert.equal(started.status,'running');assert.equal(started.job_id,second.id);
    assert.equal((await f.db.query('SELECT count(*)::int n FROM ad_provider_runs')).rows[0].n,2);
    f.advance(15000);assert.equal((await f.tick()).status,'importing');await f.tick();
    assert.equal((await f.tick()).captured,1);assert.equal(mediaCalls,2);
    assert.equal((await f.db.query("SELECT attempts FROM ad_cloud_jobs WHERE batch_key='paused-repeat'")).rows[0].attempts,0);
    assert.equal((await f.db.query('SELECT captured FROM ad_cloud_jobs WHERE id=$1',[first.id])).rows[0].captured,0);
    assert.equal((await f.run()).state,'downloading');
  } finally {await f.db.close();}
});

test('network media failures consume at most three attempts and become explicit asset errors',async()=>{
  let calls=0;
  const f=await fixture({fetchProviderImage:async()=>{calls++;throw err('MEDIA_DOWNLOAD_FAILED');}});
  try {
    await toDownload(f);await f.tick();f.advance(60001);await f.tick();f.advance(120001);
    const final=await f.tick();assert.equal(final.status,'partial');assert.equal(final.errors,1);assert.equal(calls,3);
    assert.equal((await f.db.query('SELECT attempts FROM ad_provider_assets')).rows[0].attempts,3);
    await f.tick();assert.equal(calls,3);
  } finally {await f.db.close();}
});

test('only an independent exact zero can confirm a clean empty scan, rejected rows stay partial',async()=>{
  for(const scenario of ['empty','positive','source_error']){
    let calls=0;
    const items=scenario==='source_error'?[{error:'source temporarily unavailable'}]:[];
    const f=await fixture({
      getProviderItems:async()=>({items,count:items.length,offset:0,total:items.length}),
      startProviderCountRun:async()=>{calls++;return {id:'count12345',status:'RUNNING'};},
      getProviderRun:async id=>({id,status:'SUCCEEDED',defaultDatasetId:'dataset12345',usageTotalUsd:0.001}),
      readProviderSourceCount:async()=>scenario==='positive'?3:0
    });
    try{
      await recordAdStatus(f.db,{page_id:'164143610515',ad_id:'888888',ad_status:'active',observed_at:new Date(+f.options.now()-3600000)});
      await toDownload(f);
      if(scenario!=='source_error'){
        assert.equal((await f.tick()).status,'verifying_count');f.advance(15000);
        assert.equal((await f.tick()).count_state,'importing');
        await f.tick();
      }
      const confirmed=scenario==='empty';
      assert.equal((await f.tick()).status,confirmed?'complete':'partial');
      assert.equal((await f.target()).status,confirmed?'no_ads':'partial');
      assert.equal((await f.db.query('SELECT ad_status FROM ad_live_status')).rows[0].ad_status,confirmed?'inactive':'active');
      assert.equal(calls,scenario==='source_error'?0:1);
    }finally{await f.db.close()}
  }
});

test('a provider-source recheck cannot preempt a daily page or consume a later day budget',async()=>{
  const f=await fixture();
  try{
    const day=localCloudTime(f.options.now()).day;
    await f.db.query("UPDATE ad_cloud_jobs SET batch_key=$1 WHERE brand='Telsim'",['provider-source-recheck-'+day+'-164143610515']);
    // Match the database eligibility cutoff to the worker's frozen clock.
    await f.db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,available_at) SELECT $1,brand,source_json,$2 FROM ad_cloud_jobs WHERE brand='GNÇ Kıbrıs'",['daily-'+day,f.options.now()]);
    assert.equal((await f.tick()).status,'running');
    assert.equal((await f.target()).attempts,0);
    await f.db.query("UPDATE ad_provider_runs SET state='complete'");
    f.advance(86400000);
    assert.equal((await f.tick()).status,'idle');
    assert.equal(f.stats().starts,1);
  }finally{await f.db.close()}
});

test('an isolated Apify no_items is ambiguous until an exact second result, mixed or rejected rows never qualify',async()=>{
  const source={page_id:'164143610515'};
  const noItems={url:adLibraryUrl(source),error:'no_items',errorDescription:'Empty or private data for provided input'};
  for(const scenario of ['zero','positive','unconfirmed','mixed','other_filter']){
    let calls=0;
    const items=scenario==='mixed'?[noItems,rawAd()]:scenario==='other_filter'?[{...noItems,url:noItems.url.replace('CY','ALL')}]:[noItems];
    const eligible=items.length===1&&scenario!=='other_filter';
    const f=await fixture({
      getProviderItems:async()=>({items,count:items.length,offset:0,total:items.length}),
      startProviderCountRun:async(s,options)=>{
        assert.equal(s.page_id,source.page_id);assert.equal(options.maxUsd,0.02);
        calls++;return {id:'count12345',status:'RUNNING'};
      },
      getProviderRun:async id=>({id,status:'SUCCEEDED',defaultDatasetId:id==='count12345'?'countdata':'dataset12345',usageTotalUsd:0.001}),
      readProviderSourceCount:async()=>scenario==='positive'?4:scenario==='unconfirmed'?null:0
    });
    try{
      await recordAdStatus(f.db,{...source,ad_id:'888888',ad_status:'active',observed_at:new Date(+f.options.now()-3600000)});
      const status=async()=>(await f.db.query("SELECT ad_status FROM ad_live_status WHERE ad_id='888888'")).rows[0].ad_status;
      await toDownload(f);
      const original=await f.run();
      assert.equal(original.coverage_complete,false);
      assert.equal(original.no_items_reported,eligible);
      assert.equal(original.expected_ads,null);
      if(eligible){
        assert.equal(original.last_error,'PROVIDER_SOURCE_NO_ITEMS');
        assert.equal((await f.tick()).status,'verifying_count');f.advance(15000);
        assert.equal((await f.tick()).count_state,'importing');
        assert.equal(await status(),'active');
        const result=await f.tick();
        if(result.status==='verifying_count')await f.tick();
      }else await f.tick();
      const final=await f.run();
      assert.equal(final.state,scenario==='zero'?'complete':'partial');
      assert.equal((await f.target()).status,scenario==='zero'?'no_ads':'partial');
      if(scenario==='positive')assert.equal(final.last_error,'PROVIDER_COUNT_MISMATCH');
      assert.equal(await status(),scenario==='zero'?'inactive':'active');
      assert.equal(calls,eligible?1:0);
      assert.equal(Number((await f.db.query('SELECT reserved_usd FROM ad_provider_budget')).rows[0].reserved_usd),0.10);
    }finally{await f.db.close()}
  }
});

test('Telsim CDN server failures retry the missing creative only, without new provider work',async()=>{
  let calls=0;
  const f=await fixture({
    getProviderItems:async()=>({items:[{...rawAd('999999',2),isResultComplete:true,totalCount:1}],total:1,count:1,offset:0}),
    fetchProviderImage:async()=>{
      calls++;
      if(calls===1||calls===3||calls===4)throw err('MEDIA_DOWNLOAD_FAILED',{http_status:500});
      return {bytes:jpeg,mime:'image/jpeg'};
    }
  });
  try{
    await toDownload(f);
    for(const wait of [60000,120000,240000]){
      const tick=await f.tick();
      assert.equal(tick.captured,1);assert.equal(tick.pending,1);assert.equal(tick.http_status,500);
      f.advance(wait);
    }
    const last=await f.tick();
    assert.equal(last.status,'complete');assert.equal(last.captured,2);
    assert.deepEqual((await f.db.query('SELECT attempts FROM ad_provider_assets ORDER BY attempts')).rows,[{attempts:1},{attempts:4}]);
    assert.equal(f.stats().starts,1);assert.equal(calls,5);
  }finally{await f.db.close()}
});

test('a last image waiting for a 503 Retry-After leaves the provider worker available',async()=>{
  const f=await fixture({fetchProviderImage:async()=>{throw err('MEDIA_DOWNLOAD_FAILED',{http_status:503,retry_after_ms:300000})}});
  try{
    await toDownload(f);
    assert.equal((await f.tick()).pending,1);
    assert.equal(+(await f.run()).next_poll_at,+f.options.now()+300000);
    assert.equal((await f.tick()).status,'waiting_provider');
    await f.db.query("UPDATE ad_cloud_jobs SET status='queued' WHERE brand='GNÇ Kıbrıs'");
    assert.equal((await f.tick()).status,'running');
    assert.equal(f.stats().starts,2);
  }finally{await f.db.close()}
});
