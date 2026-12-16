import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {HOME_INTERNET_SOURCES} from '../src/home-internet.js';
import {socialDirectory} from '../src/isp-registry.js';
import {adLibrarySource} from '../src/ad-cloud-capture.js';
import {queueProviderHandoff,createCloudWorker,localCloudTime,verifiedCloudSources} from '../src/ad-cloud.js';

const env={AD_CAPTURE_PROVIDER:'apify',APIFY_TOKEN:'synthetic-token',APIFY_MAX_RUN_USD:'0.10',APIFY_DAILY_BUDGET_USD:'1.00'};
const directory=socialDirectory(HOME_INTERNET_SOURCES).filter(adLibrarySource);
const verified=verifiedCloudSources(HOME_INTERNET_SOURCES).filter(x=>x.brand!=='Xrealnet');
async function fixture(){
  const db=new PGlite();await db.exec(SCHEMA_SQL);
  for(const source of directory)await db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,status,attempts,note) VALUES('old-browser',$1,$2::jsonb,'error',3,'Eski proxy hatası')",[source.brand,JSON.stringify(source)]);
  const unverified=socialDirectory(HOME_INTERNET_SOURCES).find(source=>!adLibrarySource(source));
  if(unverified)await db.query("INSERT INTO ad_cloud_jobs(batch_key,brand,source_json,status,note) VALUES('old-browser',$1,$2::jsonb,'blocked','Doğrulanmamış kaynak')",[unverified.brand,JSON.stringify(unverified)]);
  await db.query("UPDATE ad_cloud_control SET lease_owner='handoff-test',lease_until=NOW()+INTERVAL '1 day' WHERE id=1");
  return db;
}
const handoff=db=>queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',{env});

test('provider handoff recovers interrupted FixNet and queues all verified sources once',async()=>{
  const db=await fixture();
  try{
    await db.query("UPDATE ad_cloud_jobs SET status='running',attempts=2,captured=3,proxy_key='old-proxy-key',proxy_attempts=4 WHERE brand='FixNet'");
    const prior=(await db.query("SELECT * FROM ad_cloud_jobs WHERE brand<>'FixNet' ORDER BY id")).rows;
    const result=await handoff(db);assert.equal(result.recovered,1);assert.equal(result.queued,verified.length-1);
    const recovered=(await db.query("SELECT status,attempts,captured,proxy_key,proxy_attempts FROM ad_cloud_jobs WHERE brand='FixNet'")).rows[0];
    assert.deepEqual(recovered,{status:'retry',attempts:2,captured:3,proxy_key:'old-proxy-key',proxy_attempts:4});
    assert.deepEqual((await db.query("SELECT * FROM ad_cloud_jobs WHERE batch_key='old-browser' AND brand<>'FixNet' ORDER BY id")).rows,prior);
    const queued=(await db.query("SELECT brand,source_json->>'page_id' page_id FROM ad_cloud_jobs WHERE status IN ('queued','retry') AND attempts<3 ORDER BY brand")).rows;
    const byBrand=(a,b)=>a.brand.localeCompare(b.brand,'en');
    assert.deepEqual(queued.sort(byBrand),verified.map(source=>({brand:source.brand,page_id:source.page_id})).sort(byBrand));
    const count=(await db.query('SELECT count(*)::int n FROM ad_cloud_jobs')).rows[0].n;
    assert.deepEqual(await handoff(db),{recovered:0,queued:0,brands:[]});
    assert.equal((await db.query('SELECT count(*)::int n FROM ad_cloud_jobs')).rows[0].n,count);
    assert.equal((await db.query('SELECT count(*)::int n FROM ad_provider_budget')).rows[0].n,0);
  }finally{await db.close();}
});

test('exhausted interrupted browser captures retain their history and get a separate provider queue record',async()=>{
  const db=await fixture();
  try{
    await db.query("UPDATE ad_cloud_jobs SET status='running',captured=2,proxy_key='pinned',proxy_attempts=5 WHERE brand='FixNet'");
    const result=await handoff(db);assert.equal(result.recovered,1);assert.equal(result.queued,verified.length);
    const records=(await db.query("SELECT batch_key,status,attempts,captured,proxy_key,proxy_attempts FROM ad_cloud_jobs WHERE brand='FixNet' ORDER BY id")).rows;
    assert.deepEqual(records,[{batch_key:'old-browser',status:'error',attempts:3,captured:2,proxy_key:'pinned',proxy_attempts:5},
      {batch_key:'provider-source-1435421553398998',status:'queued',attempts:0,captured:0,proxy_key:null,proxy_attempts:0}]);
    // An already-seeded bootstrap batch is not recreated even after another process marks it terminal.
    await db.query("UPDATE ad_cloud_jobs SET status='error' WHERE batch_key LIKE 'provider-source-%'");
    assert.deepEqual(await handoff(db),{recovered:0,queued:0,brands:[]});
    assert.equal((await db.query("SELECT count(*)::int n FROM ad_cloud_jobs WHERE batch_key LIKE 'provider-source-%'")).rows[0].n,verified.length);
  }finally{await db.close();}
});

test('provider running and ambiguous creation history, AI candidates, and spend reservations stay untouched',async()=>{
  const db=await fixture();
  try{
    for(const [brand,state] of [['Kıbrıs Online','running'],['Nethouse','start_unknown'],['Telsim','creating']]){
      const job=(await db.query('SELECT id FROM ad_cloud_jobs WHERE brand=$1',[brand])).rows[0];
      await db.query('UPDATE ad_cloud_jobs SET status=$2 WHERE id=$1',[job.id,state==='start_unknown'?'blocked':'running']);
      await db.query('INSERT INTO ad_provider_runs(job_id,state,max_run_usd,run_id) VALUES($1,$2,0.10,$3)',[job.id,state,state==='running'?'existingRun':null]);
    }
    await db.query("INSERT INTO ad_provider_budget(day,reserved_usd,starts) VALUES('2026-09-21',0.30,3)");
    const job=(await db.query("SELECT id FROM ad_cloud_jobs WHERE brand='Nethouse'")).rows[0];
    await db.query("INSERT INTO ad_cloud_candidates(ad_key,job_id,fingerprint,payload,observed_at,status,attempts,last_error) VALUES('159064954156749:999999:1',$1,'old-fingerprint','{}'::jsonb,NOW(),'retry',2,'VISION_RATE_LIMIT')",[job.id]);
    const before={runs:(await db.query('SELECT * FROM ad_provider_runs ORDER BY job_id')).rows,budget:(await db.query('SELECT * FROM ad_provider_budget')).rows,candidates:(await db.query('SELECT * FROM ad_cloud_candidates')).rows,
      jobs:(await db.query("SELECT * FROM ad_cloud_jobs WHERE brand IN ('Kıbrıs Online','Nethouse','Telsim') ORDER BY id")).rows};
    const result=await handoff(db);assert.equal(result.recovered,0);assert.equal(result.queued,verified.length-3);
    assert.deepEqual((await db.query('SELECT * FROM ad_provider_runs ORDER BY job_id')).rows,before.runs);
    assert.deepEqual((await db.query('SELECT * FROM ad_provider_budget')).rows,before.budget);
    assert.deepEqual((await db.query('SELECT * FROM ad_cloud_candidates')).rows,before.candidates);
    assert.deepEqual((await db.query("SELECT * FROM ad_cloud_jobs WHERE brand IN ('Kıbrıs Online','Nethouse','Telsim') ORDER BY id")).rows,before.jobs);
    assert.deepEqual(await handoff(db),{recovered:0,queued:0,brands:[]});
  }finally{await db.close();}
});

test('credential rejection before provider start gets one day-scoped retry after token rotation',async()=>{
  const db=await fixture();
  try{
    const old=(await db.query("SELECT id FROM ad_cloud_jobs WHERE brand='GNÇ Kıbrıs'")).rows[0];
    await db.query("INSERT INTO ad_provider_runs(job_id,state,max_run_usd,last_error,created_at,updated_at,finished_at) VALUES($1,'error',0.10,'PROVIDER_AUTH_FAILED','2026-11-12T04:00:00Z','2026-11-12T04:00:00Z','2026-11-12T04:00:00Z')",[old.id]);
    const before={run:(await db.query('SELECT * FROM ad_provider_runs WHERE job_id=$1',[old.id])).rows[0],budget:(await db.query('SELECT * FROM ad_provider_budget')).rows};
    const options={env,now:new Date('2026-11-13T01:00:00Z')};
    const result=await queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',options);
    assert.equal(result.queued,verified.length);
    const records=(await db.query("SELECT batch_key,status,attempts FROM ad_cloud_jobs WHERE brand='GNÇ Kıbrıs' ORDER BY id")).rows;
    assert.deepEqual(records,[
      {batch_key:'old-browser',status:'error',attempts:3},
      {batch_key:'provider-credential-recovery-2026-11-13-321385064564918',status:'queued',attempts:0}
    ]);
    assert.deepEqual((await db.query('SELECT * FROM ad_provider_runs WHERE job_id=$1',[old.id])).rows[0],before.run);
    assert.deepEqual((await db.query('SELECT * FROM ad_provider_budget')).rows,before.budget);
    assert.deepEqual(await queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',options),{recovered:0,queued:0,brands:[]});
    assert.equal((await db.query("SELECT count(*)::int n FROM ad_cloud_jobs WHERE brand='GNÇ Kıbrıs'")).rows[0].n,2);
  }finally{await db.close();}
});

test('a queued future retry is retained without shortening its wait or creating a duplicate',async()=>{
  const db=await fixture();
  try{
    await db.query("UPDATE ad_cloud_jobs SET status='retry',attempts=2,available_at=NOW()+INTERVAL '2 hours' WHERE brand='FixNet'");
    const before=(await db.query("SELECT * FROM ad_cloud_jobs WHERE brand='FixNet'")).rows;
    assert.equal((await handoff(db)).queued,verified.length-1);
    assert.deepEqual((await db.query("SELECT * FROM ad_cloud_jobs WHERE brand='FixNet'")).rows,before);
    assert.equal((await db.query("SELECT count(*)::int n FROM ad_cloud_jobs WHERE brand='FixNet'")).rows[0].n,1);
  }finally{await db.close();}
});

test('handoff mutation requires the current worker lease and browser mode is unchanged',async()=>{
  const db=await fixture();
  try{
    const before=(await db.query('SELECT * FROM ad_cloud_jobs ORDER BY id')).rows;
    await assert.rejects(queueProviderHandoff(db,HOME_INTERNET_SOURCES,'expired-owner',{env}),/CLOUD_LEASE_LOST/);
    assert.deepEqual(await queueProviderHandoff(db,HOME_INTERNET_SOURCES,'expired-owner',{env:{}}),{recovered:0,queued:0,brands:[]});
    assert.deepEqual((await db.query('SELECT * FROM ad_cloud_jobs ORDER BY id')).rows,before);
  }finally{await db.close();}
});

test('worker handoff precedes daily scheduling and is restart-safe while provider configuration is missing',async()=>{
  const db=await fixture();
  try{
    await db.query("UPDATE ad_cloud_jobs SET status='running' WHERE brand='FixNet'");
    await db.query('UPDATE ad_cloud_control SET lease_owner=NULL,lease_until=NULL,scheduled_day=$1 WHERE id=1',[localCloudTime().day]);
    let ticks=0;
    const worker=createCloudWorker(db,HOME_INTERNET_SOURCES,{env:{AD_CAPTURE_PROVIDER:'apify'},log:()=>{},providerTick:async()=>{
      ticks++;
      assert.equal((await db.query("SELECT count(*)::int n FROM ad_cloud_jobs WHERE status='running' AND NOT EXISTS(SELECT 1 FROM ad_provider_runs p WHERE p.job_id=ad_cloud_jobs.id)")).rows[0].n,0);
      assert.equal((await db.query("SELECT count(*)::int n FROM ad_cloud_jobs WHERE status IN ('queued','retry') AND attempts<3")).rows[0].n,verified.length);
      return {status:'waiting_config',reason:'PROVIDER_TOKEN_MISSING'};
    }});
    assert.equal((await worker()).scan.status,'waiting_config');
    assert.equal((await worker()).scan.status,'waiting_config');assert.equal(ticks,2);
    assert.equal((await db.query('SELECT count(*)::int n FROM ad_provider_runs')).rows[0].n,0);
    assert.equal((await db.query('SELECT count(*)::int n FROM ad_provider_budget')).rows[0].n,0);
  }finally{await db.close();}
});

test('a finished daily source error gets one scoped recheck without changing the original run',async()=>{
  const db=await fixture();
  try{
    const now=new Date('2026-12-14T05:10:00Z');
    const batch='daily-'+localCloudTime(now).day;
    const job=(await db.query("UPDATE ad_cloud_jobs SET batch_key=$1,status='partial' WHERE brand='Kıbrıs Online' RETURNING id",[batch])).rows[0];
    await db.query("INSERT INTO ad_provider_runs(job_id,state,last_error,max_run_usd,finished_at,run_id,source_exhausted) VALUES($1,'partial','PROVIDER_SOURCE_ERROR',0.10,$2,'testRun',TRUE)",[job.id,now]);
    const tick=at=>queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',{env,now:at});
    await tick(now);
    await tick(new Date(+now+60000));
    const rows=(await db.query("SELECT status,available_at FROM ad_cloud_jobs WHERE brand='Kıbrıs Online' ORDER BY id")).rows;
    assert.deepEqual(rows.map(r=>r.status),['partial','queued']);
    assert.equal(+rows[1].available_at,+now+15*60000);
    await tick(new Date('2026-12-14T22:01:00Z'));
    const after=(await db.query("SELECT status FROM ad_cloud_jobs WHERE brand='Kıbrıs Online' ORDER BY id")).rows;
    assert.deepEqual(after,[{status:'partial'},{status:'skipped'}]);
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM ad_provider_budget')).rows[0].n,0);
  }finally{await db.close();}
});

test('an incomplete detail recovery excludes other pages, conflicting counts and incomplete evidence',async()=>{
  const db=await fixture();
  try{
    const now=new Date('2026-12-16T05:10:00Z');
    const jobs=await db.query(`UPDATE ad_cloud_jobs SET batch_key='daily-2026-12-16',status='partial'
      WHERE brand IN ('Telsim','KKTCELL') RETURNING id,brand,source_json`);
    for(const job of jobs.rows){
      await db.query(`INSERT INTO ad_provider_runs(job_id,state,count_last_error,last_error,max_run_usd,finished_at,run_id,source_exhausted,expected_ads)
        VALUES($1,'partial','PROVIDER_COUNT_MISMATCH','PROVIDER_COUNT_MISMATCH',0.10,$2,'testRun',TRUE,2)`,[job.id,now]);
      await db.query(`INSERT INTO ad_provider_assets(job_id,asset_key,page_id,ad_id,variant_id,payload,media_kind,status)
        VALUES($1,'asset',$2,'100000','image1',$3,'image','captured')`,[job.id,job.source_json.page_id,{ad_status:'active'}]);
    }
    const job=jobs.rows.find(j=>j.brand==='Telsim');
    const check=async()=>{
      await queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',{env,now});
      return (await db.query("SELECT brand FROM ad_cloud_jobs WHERE batch_key LIKE 'provider-source-recheck-%'")).rows;
    };
    for(const [total,limited,rejected,error] of [[0,false,0],[1,false,0],[2,true,0],[2,false,1],[2,false,0,'PROVIDER_COUNT_UNCONFIRMED']]){
      await db.query('UPDATE ad_provider_runs SET expected_ads=$2,limit_reached=$3,rows_rejected=$4,count_last_error=$5 WHERE job_id=$1',
        [job.id,total,limited,rejected,error||'PROVIDER_COUNT_MISMATCH']);
      assert.deepEqual(await check(),[]);
    }
    await db.query("UPDATE ad_provider_runs SET count_last_error='PROVIDER_COUNT_MISMATCH' WHERE job_id=$1",[job.id]);
    for(const [status,ad_status] of [['error','active'],['captured','unknown'],['captured','inactive']]){
      await db.query('UPDATE ad_provider_assets SET status=$2,payload=$3 WHERE job_id=$1',[job.id,status,{ad_status}]);
      assert.deepEqual(await check(),[]);
    }
    await db.query('UPDATE ad_provider_assets SET payload=$2 WHERE job_id=$1',[job.id,{ad_status:'active'}]);
    assert.deepEqual(await check(),[{brand:'Telsim'}]);
    const retry=await db.query("UPDATE ad_cloud_jobs SET status='error' WHERE batch_key LIKE 'provider-source-recheck-%' RETURNING id");
    await db.query(`INSERT INTO ad_provider_runs(job_id,state,last_error,max_run_usd,created_at)
      VALUES($1,'error','PROVIDER_AUTH_FAILED',0.10,NOW()+INTERVAL '15 minutes')`,[retry.rows[0].id]);
    await check();
    assert.equal((await db.query("SELECT id FROM ad_cloud_jobs WHERE batch_key LIKE 'provider-credential-recovery-%'")).rows.length,0);
  }finally{await db.close()}
});

test('an empty detail result with a confirmed positive count gets one recheck, an ambiguous count does not',async()=>{
  const db=await fixture();
  try{
    const now=new Date('2026-12-14T05:10:00Z');
    for(const [brand,expected,error] of [['KKTCELL',4,'PROVIDER_COUNT_MISMATCH'],['Telsim',null,'PROVIDER_COUNT_UNCONFIRMED']]){
      const job=(await db.query("UPDATE ad_cloud_jobs SET batch_key='daily-2026-12-14',status='partial' WHERE brand=$1 RETURNING id",[brand])).rows[0];
      await db.query(`INSERT INTO ad_provider_runs(job_id,state,last_error,max_run_usd,finished_at,run_id,source_exhausted,expected_ads,no_items_reported)
        VALUES($1,'partial',$2,0.10,$3,'testRun',TRUE,$4,TRUE)`,[job.id,error,now,expected]);
    }
    for(let i=0;i<2;i++)await queueProviderHandoff(db,HOME_INTERNET_SOURCES,'handoff-test',{env,now});
    const rows=(await db.query("SELECT brand FROM ad_cloud_jobs WHERE batch_key LIKE 'provider-source-recheck-%'")).rows;
    assert.deepEqual(rows,[{brand:'KKTCELL'}]);
  }finally{await db.close()}
});
