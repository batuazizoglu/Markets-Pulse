import {createHash} from 'node:crypto';
import {socialDirectory} from './isp-registry.js';
import {adLibrarySource} from './ad-cloud-capture.js';
import {providerConfig,providerHttpDiagnostics,startProviderRun,startProviderCountRun,getProviderRun,findProviderRun,getProviderItems,readProviderSourceCount,fetchProviderImage} from './ad-provider-client.js';
import {normalizeProviderItem} from './ad-provider-normalize.js';
import {activeVisualSql,getAdLifecyclePolicy,liveAdWindow,recordAdStatus,retireMissingAds} from './ad-live.js';

const ACTIVE = ['creating','running','importing','downloading'];
const ID = /^\d{5,30}$/;
const CLIENT = {startProviderRun,startProviderCountRun,getProviderRun,findProviderRun,getProviderItems,readProviderSourceCount,fetchProviderImage,normalizeProviderItem};
const sha = value => createHash('sha256').update(value).digest('hex');
const safeCode = error => /^(?:PROVIDER|MEDIA|CLOUD)_[A-Z0-9_]+$/.test(error?.code || error?.message || '') ? (error.code || error.message) : 'PROVIDER_OPERATION_FAILED';
const dayAt = (date,timeZone='Asia/Famagusta') => new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
const after = (date,delay) => new Date(Math.min(Date.UTC(9999,11,31),+date+delay));
const delayFor = error => Math.max(60000,Number.isFinite(error?.retry_after_ms) && error.retry_after_ms>0 ? error.retry_after_ms : 60000);
const isRate = error => error?.http_status===429 || /RATE_LIMITED$/.test(safeCode(error));
const isAuth = error => [401,403,407,451].includes(error?.http_status) || /(?:AUTH_FAILED|ACCESS_DENIED)$/.test(safeCode(error));
// Only CDN throttling and transient server failures get extra attempts. The same persisted cap applies to
// selecting work and recovering an attempt interrupted by a worker restart.
const MEDIA_TRANSIENT_ATTEMPTS=5;
const mediaAttemptLimitSql=`CASE WHEN last_error IN ('MEDIA_RATE_LIMITED','MEDIA_SERVER_UNAVAILABLE') THEN ${MEDIA_TRANSIENT_ATTEMPTS} ELSE 3 END`;

async function transaction(pool,owner,assertLease,fn) {
  const db=pool.connect ? await pool.connect() : pool;
  try {await db.query('BEGIN');await assertLease(db,owner);const result=await fn(db);await db.query('COMMIT');return result;}
  catch(error) {await db.query('ROLLBACK');throw error;}
  finally {db.release?.();}
}
async function counts(db,jobId) {
  return (await db.query(`SELECT COUNT(DISTINCT ad_id)::int ads,COUNT(*)::int assets,
    COUNT(*) FILTER(WHERE status='captured')::int captured,
    COUNT(*) FILTER(WHERE status IN ('pending','retry'))::int pending,
    COUNT(*) FILTER(WHERE status='missing')::int missing,
    COUNT(*) FILTER(WHERE status='error')::int errors
    FROM ad_provider_assets WHERE job_id=$1`,[jobId])).rows[0];
}
export function providerCoverageReasons(run,tally){
  if(run.state==='complete')return [];
  const reasons=[];
  if(run.limit_reached)reasons.push('limit_reached');
  if(run.coverage_denied)reasons.push('supplier_incomplete');
  if(!run.source_exhausted)reasons.push('dataset_incomplete');
  if(run.rows_rejected)reasons.push('rejected_rows');
  if(run.no_items_reported)reasons.push('empty_or_private');
  if(tally.pending)reasons.push('media_pending');
  if(tally.missing||tally.errors)reasons.push('media_missing');
  if(['creating','running','importing'].includes(run.count_state))reasons.push('source_count_pending');
  if(run.count_state==='start_unknown')reasons.push('source_count_start_unknown');
  if(run.count_state==='error')reasons.push(run.count_last_error==='PROVIDER_COUNT_DECREASED'?'recheck_count_decreased':'source_count_failed');
  if(run.expected_ads==null)reasons.push('expected_count_missing');
  else if(Number(run.expected_ads)!==Number(tally.ads))reasons.push('count_mismatch');
  if(!run.coverage_complete&&!reasons.length)reasons.push('supplier_confirmation_missing');
  return reasons;
}

async function finish(db,run,now) {
  const tally=await counts(db,run.job_id);
  if(tally.pending){
    // A long wait on the last asset must leave the worker free for another
    // advertiser without shortening a source-wide rate-limit pause.
    await db.query(`UPDATE ad_provider_runs SET updated_at=$2,next_poll_at=GREATEST(next_poll_at,
      (SELECT MIN(available_at) FROM ad_provider_assets WHERE job_id=$1 AND status IN ('pending','retry')))
      WHERE job_id=$1`,[run.job_id,now]);
    return {...tally,status:'downloading',job_id:run.job_id};
  }
  const zeroVerified=!run.no_items_reported||(run.count_state==='complete'&&run.expected_ads===0);
  const recheckVerified=run.source_json.recheck_min_ads==null || run.count_state==='complete';
  const complete=zeroVerified && recheckVerified && run.coverage_complete && !run.coverage_denied && run.source_exhausted && !run.limit_reached && !run.rows_rejected && !tally.missing && !tally.errors && run.expected_ads!=null && run.expected_ads===tally.ads;
  const state=complete ? 'complete' : 'partial';
  const jobStatus=complete ? (tally.ads===0 ? 'no_ads' : 'ok') : 'partial';
  const note=run.count_last_error==='PROVIDER_COUNT_DECREASED'
    ?'Ek kontrolde toplam reklam sayısı düştü. Kapsam doğrulanamadı.':run.no_items_reported&&!complete
    ?(run.expected_ads>0?'Sağlayıcı reklam bildirdi ancak ayrıntılar alınamadı.':'Sağlayıcı boş veya erişilemeyen sonuç bildirdi. Reklam sayısı doğrulanamadı.')
    :`Sağlayıcıdan ${tally.ads} reklamda ${tally.assets} görsel kaydı bulundu; ${tally.captured} görsel arşivlendi, ${tally.missing+tally.errors} eksik/hatalı. `+
    (complete ? 'Sağlayıcının bildirdiği sonuçlar tamamlandı.' : 'Kaynak kapsamının tamamı doğrulanmadı; sonuçlar kısmi olarak gösteriliyor.');
  await db.query(`UPDATE ad_provider_runs SET state=$2,updated_at=$3,finished_at=$3,coverage_complete=$4,
    last_error=CASE WHEN last_error='MEDIA_RATE_LIMITED' AND $5 THEN count_last_error ELSE last_error END
    WHERE job_id=$1`,[run.job_id,state,now,complete,!tally.errors]);
  await db.query('UPDATE ad_cloud_jobs SET status=$2,note=$3,finished_at=$4 WHERE id=$1',[run.job_id,jobStatus,note,now]);
  if(complete){
    const seen=(await db.query('SELECT DISTINCT ad_id FROM ad_provider_assets WHERE job_id=$1',[run.job_id])).rows.map(row=>row.ad_id);
    await retireMissingAds(db,run.source_json.page_id,seen,run.created_at);
  }
  return {...tally,status:state,job_id:run.job_id,brand:run.brand,coverage_complete:complete,expected_ads:run.expected_ads,coverage_reasons:complete?[]:providerCoverageReasons(run,tally)};
}

async function verifyMissingTotal(run,{atomic,api,env,now,timezone}){
  const allowance=Number(run.count_max_usd);
  const waiting=()=>({status:'verifying_count',job_id:run.job_id,brand:run.brand,count_state:run.count_state,
    retry_at:run.count_next_poll_at?new Date(run.count_next_poll_at).toISOString():null});
  const fail=async(code,state='error')=>{
    await atomic(db=>db.query(`UPDATE ad_provider_runs SET count_state=$2,count_last_error=$3,last_error=$3,
      coverage_complete=FALSE,updated_at=$4,next_poll_at=$4 WHERE job_id=$1`,[run.job_id,state,code,now]));
    Object.assign(run,{count_state:state,count_last_error:code,last_error:code,coverage_complete:false});
    return null;
  };
  const retry=async error=>{
    if(isAuth(error)||(!isRate(error)&&run.count_poll_attempts>=2))return fail(safeCode(error));
    const next=after(now,isRate(error)?delayFor(error):60000*Math.pow(2,run.count_poll_attempts));
    const wake=new Date(Math.min(+next,+new Date(run.created_at)+2*3600000+1));
    await atomic(db=>db.query(`UPDATE ad_provider_runs SET count_poll_attempts=count_poll_attempts+1,
      count_last_error=$2,count_next_poll_at=$3,next_poll_at=$5,updated_at=$4 WHERE job_id=$1`,[run.job_id,safeCode(error),next,now,wake]));
    run.count_next_poll_at=next;
    return waiting();
  };
  if(run.count_attempted){
    // A persisted POST fence with no accepted ID must never issue another POST.
    if(!run.count_state||run.count_state==='creating')return fail('PROVIDER_COUNT_START_UNKNOWN','start_unknown');
    if(['complete','error','start_unknown'].includes(run.count_state))return null;
    if(now-new Date(run.created_at)>2*3600000)return fail('PROVIDER_COUNT_TIMEOUT');
    if(+new Date(run.count_next_poll_at)>+now)return waiting();
    if(run.count_state==='running'){
      let result;
      try{result=await api.getProviderRun(run.count_run_id,{env});}catch(error){return retry(error);}
      if(['FAILED','TIMED-OUT','ABORTED'].includes(result.status))return fail('PROVIDER_COUNT_'+result.status.replace(/-/g,'_'));
      if(result.status==='SUCCEEDED'&&(!result.defaultDatasetId||!Number.isFinite(result.usageTotalUsd)||result.usageTotalUsd>=allowance))
        return fail(!result.defaultDatasetId?'PROVIDER_COUNT_DATASET_MISSING':'PROVIDER_COUNT_BUDGET_UNCONFIRMED');
      const state=result.status==='SUCCEEDED'?'importing':'running',next=state==='running'?after(now,30000):now;
      await atomic(db=>db.query(`UPDATE ad_provider_runs SET count_state=$2,count_dataset_id=$3,count_usage_usd=$4,
        count_poll_attempts=0,count_last_error=NULL,count_next_poll_at=$5,next_poll_at=$5,updated_at=$6 WHERE job_id=$1`,
      [run.job_id,state,result.defaultDatasetId,result.usageTotalUsd,next,now]));
      Object.assign(run,{count_state:state,count_next_poll_at:next});
      return waiting();
    }
    let total;
    try{total=await api.readProviderSourceCount(run.source_json,{id:run.count_run_id,status:'SUCCEEDED',
      defaultDatasetId:run.count_dataset_id,usageTotalUsd:run.count_usage_usd==null?null:Number(run.count_usage_usd)}, {env,maxUsd:allowance});}
    catch(error){return retry(error);}
    if(!Number.isSafeInteger(total)||total<0||total>2147483647)return fail('PROVIDER_COUNT_UNCONFIRMED');
    const tally=await atomic(db=>counts(db,run.job_id));
    // An alternate sort must not turn a 5/10 gap into a successful 5/5.
    // The earlier total is a floor for this recheck only, never evidence
    // that the new dataset is complete. Tomorrow starts independently.
    const decreased=total<(run.source_json.recheck_min_ads??0);
    const consistent=!decreased&&(run.expected_ads==null||run.expected_ads===total)&&total===tally.ads;
    const countError=consistent?null:decreased?'PROVIDER_COUNT_DECREASED':'PROVIDER_COUNT_MISMATCH';
    await atomic(db=>db.query(`UPDATE ad_provider_runs SET expected_ads=COALESCE(expected_ads,$2),
      coverage_complete=$3,coverage_denied=coverage_denied OR NOT $3,count_state=$4,count_last_error=$5,
      last_error=$5,updated_at=$6,next_poll_at=$6 WHERE job_id=$1`,
    [run.job_id,total,consistent,consistent?'complete':'error',countError,now]));
    Object.assign(run,{expected_ads:run.expected_ads??total,coverage_complete:consistent,coverage_denied:run.coverage_denied||!consistent,
      count_state:consistent?'complete':'error',count_last_error:countError});
    return waiting();
  }
  const budgetDay=run.budget_day||dayAt(new Date(run.created_at),timezone);
  const summarySufficient=run.coverage_complete&&run.expected_ads!=null&&run.source_json.recheck_min_ads==null;
  if(!allowance||run.coverage_denied||run.limit_reached||!run.source_exhausted||run.rows_rejected||
    run.item_count==null||summarySufficient||dayAt(now,timezone)!==budgetDay||now-new Date(run.created_at)>2*3600000)return null;
  const reserved=await atomic(async db=>{
    // The detail and count calls share one reservation. Persist the count POST fence
    // before networking, and retain the accepted run ID for every later read.
    const claim=await db.query(`UPDATE ad_provider_runs SET count_attempted=TRUE,count_state='creating',count_started_at=$2,
      count_next_poll_at=$2,updated_at=$2 WHERE job_id=$1 AND NOT count_attempted AND state='downloading'
        AND (EXISTS (SELECT 1 FROM ad_provider_assets WHERE job_id=$1)
          OR ((item_count=0 OR (item_count=1 AND no_items_reported))
            AND source_exhausted AND rows_rejected=0 AND NOT coverage_denied
            AND NOT limit_reached AND usage_usd IS NOT NULL AND usage_usd<max_run_usd))
        AND NOT EXISTS (SELECT 1 FROM ad_provider_assets WHERE job_id=$1 AND payload->>'ad_status' IS DISTINCT FROM 'active')
      RETURNING job_id`,[run.job_id,now]);
    if(!claim.rows.length)return false;
    await db.query('UPDATE ad_provider_budget SET starts=starts+1 WHERE day=$1',[budgetDay]);
    return true;
  });
  if(!reserved)return null;
  let result;
  try{result=await api.startProviderCountRun(run.source_json,{env,maxUsd:allowance});}
  catch(error){return fail(safeCode(error),error?.ambiguous?'start_unknown':'error');}
  const next=after(now,15000);
  await atomic(db=>db.query(`UPDATE ad_provider_runs SET count_state='running',count_run_id=$2,count_dataset_id=$3,
    count_usage_usd=$4,count_next_poll_at=$5,next_poll_at=$5,updated_at=$6 WHERE job_id=$1`,
  [run.job_id,result.id,result.defaultDatasetId,result.usageTotalUsd,next,now]));
  Object.assign(run,{count_state:'running',count_next_poll_at:next});
  return waiting();
}

/** One bounded provider operation per tick; external runs are never restarted by polling. */
export async function runProviderTick(pool,sources,{env=process.env,owner,assertLease,persistCapture,normalizeImage,now=()=>new Date(),client={}}={}) {
  const config=providerConfig(env),api={...CLIENT,...client};
  if(config.mode==='browser')return {status:'disabled'};
  if(!config.configured)return {status:'waiting_config',reason:config.code};
  if(typeof assertLease!=='function')throw new Error('PROVIDER_LEASE_REQUIRED');
  const clock=typeof now==='function' ? now : ()=>new Date(now);
  const atomic=fn=>transaction(pool,owner,assertLease,fn);
  const stamp=()=>new Date(clock());
  const {timezone}=await getAdLifecyclePolicy(pool);
  const readExpired=r=>r.state==='running' ? +stamp()-+new Date(r.created_at)>2*3600000 : r.state==='importing' && r.read_failed_at && +stamp()-+new Date(r.read_failed_at)>2*3600000;
  const operationFor=run=>run.state==='running'?'poll':run.state==='importing'?'dataset':'start';
  const markError=async(run,error,state='error')=>atomic(async db=>{
    const code=safeCode(error),at=stamp(),diagnostics=providerHttpDiagnostics(error);
    await db.query('UPDATE ad_provider_runs SET state=$2,last_error=$3,updated_at=$4,finished_at=$4 WHERE job_id=$1',[run.job_id,state,code,at]);
    if(state==='start_unknown')await db.query('UPDATE ad_provider_runs SET next_poll_at=$2 WHERE job_id=$1',[run.job_id,after(at,300000)]);
    const http=diagnostics.http_status?` (HTTP ${diagnostics.http_status})`:'';
    await db.query('UPDATE ad_cloud_jobs SET status=$2,note=$3,finished_at=$4 WHERE id=$1',[run.job_id,state==='start_unknown'?'blocked':'error',state==='start_unknown'?'Sağlayıcı başlatma yanıtı belirsiz'+http+'; mükerrer ücret oluşmaması için yeni çalışma başlatılmadı.':'Sağlayıcı aktarımı tamamlanamadı: '+code+http+'. Arşivlenen kanıtlar korunuyor.',at]);
    return {status:state,reason:code,job_id:run.job_id,operation:operationFor(run),...diagnostics};
  });
  const retryRead=async(run,error)=>{
    const expired=readExpired(run);
    if(isAuth(error) || expired || (!isRate(error) && run.poll_attempts>=2)) {
      if(run.state!=='importing')return markError(run,error);
      // Preserve metadata already imported from an incomplete/failed dataset read.
      return atomic(async db=>{
        const at=stamp(),code=expired?'PROVIDER_IMPORT_TIMEOUT':safeCode(error);
        await db.query("UPDATE ad_provider_runs SET state='downloading',coverage_denied=TRUE,coverage_complete=FALSE,last_error=$2,next_poll_at=$3,updated_at=$3 WHERE job_id=$1",[run.job_id,code,at]);
        return {status:'downloading',job_id:run.job_id,reason:code,operation:operationFor(run),...providerHttpDiagnostics(error)};
      });
    }
    return atomic(async db=>{
      const at=stamp(),retryAt=after(at,isRate(error)?delayFor(error):60000*Math.pow(2,run.poll_attempts));
      await db.query('UPDATE ad_provider_runs SET poll_attempts=poll_attempts+1,last_error=$2,next_poll_at=$3,updated_at=$4,read_failed_at=COALESCE(read_failed_at,$4) WHERE job_id=$1',[run.job_id,safeCode(error),retryAt,at]);
      return {status:'waiting_provider',reason:safeCode(error),retry_at:retryAt.toISOString(),job_id:run.job_id,operation:operationFor(run),...providerHttpDiagnostics(error)};
    });
  };

  const active=(await pool.query(`SELECT r.*,j.brand,j.source_json FROM ad_provider_runs r JOIN monitored_ad_cloud_jobs j ON j.id=r.job_id
    WHERE r.state=ANY($1::text[]) ORDER BY r.updated_at,r.job_id`,[ACTIVE])).rows;
  let run=active.find(r=>r.state==='creating' || readExpired(r) || +new Date(r.next_poll_at)<=+stamp());
  const waiting=()=>({status:'waiting_provider',job_id:active[0].job_id,retry_at:new Date(Math.min(...active.map(r=>+new Date(r.next_poll_at)))).toISOString()});
  if(!run) {
    // At most one extra supplier run can progress while another source honors its wait period.
    if(active.length>=2)return waiting();
    if(!active.length){
      const unknown=(await pool.query(`SELECT r.*,j.source_json FROM ad_provider_runs r JOIN monitored_ad_cloud_jobs j ON j.id=r.job_id
        WHERE r.state='start_unknown' AND r.run_id IS NULL AND r.next_poll_at<=$1 ORDER BY r.next_poll_at,r.job_id LIMIT 1`,[stamp()])).rows[0];
      if(unknown){
        // Reserve the read before networking; failed/missing/ambiguous matches
        // retain the creation fence and budget, and are read at most once a day.
        await atomic(db=>db.query('UPDATE ad_provider_runs SET next_poll_at=$2,reconciled_at=NULL WHERE job_id=$1',[unknown.job_id,after(stamp(),86400000)]));
        let found;
        try{found=await api.findProviderRun(unknown.source_json,{createdAt:unknown.created_at,env});}
        catch(error){
          if(isRate(error))await atomic(db=>db.query('UPDATE ad_provider_runs SET next_poll_at=GREATEST(next_poll_at,$2) WHERE job_id=$1',[unknown.job_id,after(stamp(),delayFor(error))]));
          return {status:'start_unknown',job_id:unknown.job_id,operation:'reconcile',reason:safeCode(error),...providerHttpDiagnostics(error)};
        }
        if(!found){
          await atomic(db=>db.query("UPDATE ad_provider_runs SET reconciled_at=$2 WHERE job_id=$1 AND state='start_unknown'",[unknown.job_id,stamp()]));
          return {status:'start_unknown',job_id:unknown.job_id,operation:'reconcile',reason:'PROVIDER_MATCH_UNCONFIRMED'};
        }
        return atomic(async db=>{
          // A supplier run can belong to only one persisted local job.
          const used=await db.query('SELECT job_id FROM ad_provider_runs WHERE run_id=$1 AND job_id<>$2',[found.id,unknown.job_id]);
          if(used.rows.length)return {status:'start_unknown',job_id:unknown.job_id,operation:'reconcile',reason:'PROVIDER_MATCH_CONFLICT'};
          const failed=['FAILED','TIMED-OUT','ABORTED'].includes(found.status),terminal=failed||found.status==='SUCCEEDED';
          const state=terminal?(found.defaultDatasetId?'importing':'error'):'running',at=stamp();
          await db.query(`UPDATE ad_provider_runs SET run_id=$2,dataset_id=$3,state=$4,usage_usd=$5,
            coverage_denied=coverage_denied OR $6,limit_reached=limit_reached OR $7,
            updated_at=$8,next_poll_at=$8,reconciled_at=$8,finished_at=CASE WHEN $4='error' THEN $8::timestamptz ELSE NULL END,
            read_failed_at=NULL,poll_attempts=0,last_error=$9 WHERE job_id=$1`,
            [unknown.job_id,found.id,found.defaultDatasetId,state,found.usageTotalUsd,failed,
              found.usageTotalUsd!=null&&found.usageTotalUsd>=Number(unknown.max_run_usd),at,failed?'PROVIDER_RUN_'+found.status.replace(/-/g,'_'):state==='error'?'PROVIDER_DATASET_MISSING':null]);
          await db.query('UPDATE ad_cloud_jobs SET status=$2,finished_at=$4,note=$3 WHERE id=$1',[unknown.job_id,state==='error'?'error':'running',
            state==='error'?'Önceki sağlayıcı çalışması bulundu, okunabilir veri kümesi yok.':'Önceki sağlayıcı çalışması bulundu. Mevcut sonuç okunuyor.',state==='error'?at:null]);
          return {status:state,job_id:unknown.job_id,operation:'reconcile',recovered:true};
        });
      }
    }
    const directory=socialDirectory(sources);
    const today=dayAt(stamp(),timezone);
    const eligible=(await pool.query(`SELECT j.* FROM monitored_ad_cloud_jobs j LEFT JOIN ad_provider_runs r ON r.job_id=j.id
      WHERE r.job_id IS NULL AND j.status IN ('queued','retry') AND j.available_at<=$1 AND j.attempts<3
      AND NOT EXISTS(SELECT 1 FROM ad_provider_runs old JOIN ad_cloud_jobs prior ON prior.id=old.job_id
        WHERE prior.source_json->>'page_id'=j.source_json->>'page_id' AND (
          old.state IN ('creating','running','importing','downloading')
          OR (old.state='start_unknown' AND (
            j.batch_key<>$2 OR old.reconciled_at IS NULL OR old.created_at > $1::timestamptz - INTERVAL '2 hours'
            OR (old.created_at AT TIME ZONE $3)::date >= $4::date))))
      AND (j.batch_key NOT LIKE 'provider-source-recheck-%'
        OR j.batch_key='provider-source-recheck-'||$4::text||'-'||(j.source_json->>'page_id'))
      ORDER BY (j.batch_key LIKE 'provider-source-recheck-%'),j.id`,[stamp(),'daily-'+today,timezone,today])).rows;
    const job=eligible.find(j=>ID.test(String(j.source_json?.page_id || '')) && directory.some(s=>s.brand===j.brand && s.page_id===j.source_json.page_id));
    if(!job)return active.length?waiting():{status:'idle'};
    // Both actor calls share the single existing per-page reservation.
    const budgetCents=Math.round(config.maxRunUsd*100);
    const countCents=Math.min(2,Math.floor(budgetCents/4));
    const detailMaxUsd=(budgetCents-countCents)/100;
    const reserved=await atomic(async db=>{
      const at=stamp(),day=dayAt(at,timezone);
      await db.query('INSERT INTO ad_provider_budget(day) VALUES($1) ON CONFLICT DO NOTHING',[day]);
      const budget=(await db.query('SELECT reserved_usd FROM ad_provider_budget WHERE day=$1 FOR UPDATE',[day])).rows[0];
      if(Number(budget.reserved_usd)+config.maxRunUsd>config.dailyBudgetUsd+0.0000001)return false;
      const inserted=await db.query(`INSERT INTO ad_provider_runs(job_id,state,max_run_usd,created_at,updated_at,next_poll_at,count_max_usd,budget_day)
        VALUES($1,'creating',$2,$3,$3,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING job_id`,[job.id,detailMaxUsd,at,countCents/100,day]);
      if(!inserted.rows.length)return false;
      await db.query('UPDATE ad_provider_budget SET reserved_usd=reserved_usd+$2,starts=starts+1 WHERE day=$1',[day,config.maxRunUsd]);
      await db.query("UPDATE ad_cloud_jobs SET status='running',attempts=attempts+1,started_at=$2,note='Reklam sağlayıcısında çalışma başlatılıyor.' WHERE id=$1",[job.id,at]);
      return true;
    });
    if(!reserved)return {status:'daily_budget',reason:'PROVIDER_DAILY_BUDGET',job_id:job.id};
    run={job_id:job.id,brand:job.brand,source_json:job.source_json};
    let result;
    try {result=await api.startProviderRun(job.source_json,{env,maxUsd:detailMaxUsd});}
    catch(error) {return markError(run,error,error?.ambiguous?'start_unknown':'error');}
    // Failure to persist an accepted run leaves the creation fence intact. Never issue another POST.
    return atomic(async db=>{
      const at=stamp();
      await db.query("UPDATE ad_provider_runs SET state='running',run_id=$2,dataset_id=$3,usage_usd=$4,updated_at=$5,next_poll_at=$6 WHERE job_id=$1",[job.id,result.id,result.defaultDatasetId,result.usageTotalUsd,at,after(at,15000)]);
      await db.query("UPDATE ad_cloud_jobs SET note='Reklam sağlayıcısı çalışıyor; sayfayı kapatabilirsiniz.' WHERE id=$1",[job.id]);
      return {status:'running',job_id:job.id};
    });
  }
  if(run.state==='creating')return markError(run,{code:'PROVIDER_START_UNKNOWN'},'start_unknown');
  // Expiry is a local state transition and never shortens a supplier Retry-After by issuing another request.
  if(readExpired(run)) {
    if(run.state==='running')return markError(run,{code:'PROVIDER_RUN_TIMEOUT'});
    return retryRead(run,{code:'PROVIDER_IMPORT_TIMEOUT'});
  }
  if(+new Date(run.next_poll_at)>+stamp())return {status:'waiting_provider',job_id:run.job_id,retry_at:new Date(run.next_poll_at).toISOString()};
  if(run.state==='running') {
    // The supplier run has its own 15-minute timeout. Polling cannot spend on a replacement run.
    if(+stamp()-+new Date(run.created_at)>2*3600000)return markError(run,{code:'PROVIDER_RUN_TIMEOUT'});
    let result;
    try {result=await api.getProviderRun(run.run_id,{env});}
    catch(error) {return retryRead(run,error);}
    const failed=['FAILED','TIMED-OUT','ABORTED'].includes(result.status);
    if(failed && !result.defaultDatasetId)return markError(run,{code:'PROVIDER_RUN_'+result.status.replace(/-/g,'_')});
    if(result.status==='SUCCEEDED' && !result.defaultDatasetId)return markError(run,{code:'PROVIDER_DATASET_MISSING'});
    return atomic(async db=>{
      const at=stamp(),state=result.status==='SUCCEEDED' || failed?'importing':'running';
      const limited=result.usageTotalUsd!=null && result.usageTotalUsd>=Number(run.max_run_usd);
      await db.query('UPDATE ad_provider_runs SET state=$2,dataset_id=COALESCE($3,dataset_id),usage_usd=$4,limit_reached=limit_reached OR $5,poll_attempts=0,last_error=$8,coverage_denied=coverage_denied OR $9,next_poll_at=$6,updated_at=$7,read_failed_at=NULL WHERE job_id=$1',[run.job_id,state,result.defaultDatasetId,result.usageTotalUsd,limited,state==='running'?after(at,30000):at,at,failed?'PROVIDER_RUN_'+result.status.replace(/-/g,'_'):null,failed]);
      return {status:state,job_id:run.job_id};
    });
  }
  if(run.state==='importing') {
    let page;
    try {page=await api.getProviderItems(run.dataset_id,{offset:run.dataset_offset,limit:20,env});}
    catch(error) {return retryRead(run,error);}
    const normalized=page.items.map(item=>{
      try {return api.normalizeProviderItem(item,run.source_json);}
      catch {return {kind:'invalid',assets:[],error:'PROVIDER_ITEM_INVALID'};}
    });
    return atomic(async db=>{
      const at=stamp();let rejected=0,expected=run.expected_ads,complete=run.coverage_complete,denied=run.coverage_denied,lastError=run.last_error;
      let summaryComplete=run.source_summary_complete;
      const noItems=page.offset===0&&page.total===1&&normalized.length===1&&normalized[0].kind==='empty_hint'
        &&!denied&&!run.limit_reached&&!run.rows_rejected&&!run.rows_imported;
      for(const row of normalized) {
        if(row.expected_count!=null){
          if(expected!=null && expected!==row.expected_count)denied=true;
          expected??=row.expected_count;
        }
        if(row.complete===false)denied=true;
        // An ad-level flag alone says nothing about the remaining source results.
        if(row.complete===true && (row.kind==='summary'||row.expected_count!=null))complete=true;
        if(row.kind==='summary' && row.complete===true)summaryComplete=true;
        if(row.kind==='summary' && row.expected_count>0 && row.complete!==false)complete=true;
        if(row.kind==='summary')continue;
        if(noItems){lastError=row.error;complete=false;continue;}
        if(row.kind!=='ad' || row.page_id!==String(run.source_json.page_id) || !ID.test(row.ad_id) || !Array.isArray(row.assets) || row.assets.length>1000) {rejected++;lastError=row.error || 'PROVIDER_ITEM_INVALID';denied=true;continue;}
        if(row.ad_status!=='active')denied=true;
        await recordAdStatus(db,{...row,observed_at:run.created_at});
        for(const asset of row.assets) {
          if(!/^[a-zA-Z0-9_-]{1,40}$/.test(asset.variant_id || '') || !['image','video_preview'].includes(asset.kind) || !Array.isArray(asset.urls)) {rejected++;lastError='PROVIDER_ASSET_INVALID';continue;}
          const key=[row.page_id,row.ad_id,asset.variant_id].join(':'),missing=!asset.urls.length;
          const payload={brand:run.brand,page_id:row.page_id,ad_id:row.ad_id,variant_id:asset.variant_id,source_url:adLibrarySource(run.source_json),
            ad_status:row.ad_status,status_observed_at:run.created_at,started_on:row.started_on,ad_text:asset.ad_text || row.ad_text || '',has_video:asset.kind==='video_preview',media_kind:asset.kind,media:{kind:asset.kind,urls:asset.urls}};
          await db.query(`INSERT INTO ad_provider_assets(job_id,asset_key,page_id,ad_id,variant_id,payload,source_url,media_kind,status,last_error,created_at,updated_at,available_at)
            VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$11,$11) ON CONFLICT(job_id,asset_key) DO NOTHING`,
          [run.job_id,key,row.page_id,row.ad_id,asset.variant_id,JSON.stringify(payload),asset.urls[0] || null,asset.kind,missing?'missing':'pending',missing?'MEDIA_URL_MISSING':null,at]);
        }
      }
      const offset=page.offset+page.count,exhausted=offset===page.total;
      if(run.item_count!=null && run.dataset_offset>0 && run.item_count!==page.total)denied=true;
      const tally=await counts(db,run.job_id);
      // The only positive confirmation without a total is an explicit source-wide
      // summary. Count distinct IDs only after the last page has been validated.
      if(exhausted && summaryComplete && !denied && !run.limit_reached && !run.rows_rejected && !rejected && expected==null && tally.ads>0)
        expected=tally.ads;
      await db.query(`UPDATE ad_provider_runs SET dataset_offset=$2,item_count=$3,expected_ads=$4,rows_imported=rows_imported+$5,
        rows_rejected=rows_rejected+$6,source_exhausted=$7,coverage_complete=$8,state=$9,last_error=$10,poll_attempts=0,updated_at=$11,next_poll_at=$11,coverage_denied=$12,source_summary_complete=$13,no_items_reported=$14,read_failed_at=NULL WHERE job_id=$1`,
      [run.job_id,offset,page.total,expected,page.count,rejected,exhausted,complete && !denied,exhausted?'downloading':'importing',lastError,at,denied,summaryComplete,noItems]);
      return {status:exhausted?'downloading':'importing',job_id:run.job_id,rows_imported:run.rows_imported+page.count,...tally};
    });
  }
  if(run.state==='downloading') {
    if(typeof persistCapture!=='function' || typeof normalizeImage!=='function')throw new Error('PROVIDER_CAPTURE_HELPER_REQUIRED');
    const countCheck=await verifyMissingTotal(run,{atomic,api,env,now:stamp(),timezone});
    if(countCheck)return countCheck;
    const deadline=Date.now()+90000,throttled=run.last_error==='MEDIA_RATE_LIMITED';
    let processed=0,diagnostics={};
    for(;processed<(throttled?1:3) && Date.now()<deadline-25000;processed++) {
      const asset=(await pool.query(`SELECT * FROM ad_provider_assets WHERE job_id=$1 AND status IN ('pending','retry')
        AND attempts<${mediaAttemptLimitSql} AND available_at<=$2 ORDER BY asset_key LIMIT 1`,[run.job_id,stamp()])).rows[0];
      if(!asset)break;
      // Reserve the attempt before the request. Restarted downloads retain retry accounting.
      await atomic(async db=>{
        const at=stamp();
        await db.query("UPDATE ad_provider_assets SET status='retry',attempts=attempts+1,available_at=$3,updated_at=$4 WHERE job_id=$1 AND asset_key=$2",[run.job_id,asset.asset_key,after(at,60000),at]);
        // After a 429 resume this source at one request per minute, even across restarts.
        if(throttled)await db.query('UPDATE ad_provider_runs SET next_poll_at=$2 WHERE job_id=$1',[run.job_id,after(at,60000)]);
      });
      try {
        const image=await api.fetchProviderImage(asset.payload.media,{});
        const bytes=await normalizeImage(image);
        const at=stamp(),capturedAt=at.toISOString();
        if(!Buffer.isBuffer(bytes) || bytes.length>1500000 || bytes.length<3 || bytes[0]!==255 || bytes[1]!==216 || bytes[2]!==255)throw Object.assign(new Error('MEDIA_INVALID_JPEG'),{code:'MEDIA_INVALID_JPEG'});
        const {media,...payload}=asset.payload,evidence=[{bytes,sha256:sha(bytes),captured_at:capturedAt,role:'creative'}];
        await atomic(async db=>{
          await persistCapture(db,{...payload,observed_at:capturedAt,evidence},{id:run.job_id,brand:run.brand,source_json:run.source_json});
          await db.query("UPDATE ad_provider_assets SET status='captured',evidence_sha256=$3,last_error=NULL,updated_at=$4 WHERE job_id=$1 AND asset_key=$2",[run.job_id,asset.asset_key,evidence[0].sha256,at]);
        });
      } catch(error) {
        if(safeCode(error)==='CLOUD_LEASE_LOST')throw error;
        diagnostics={reason:safeCode(error),operation:'media',...providerHttpDiagnostics(error)};
        const limited=isRate(error);
        const unavailable=safeCode(error)==='MEDIA_DOWNLOAD_FAILED'&&[500,502,503,504].includes(error.http_status);
        const code=limited?'MEDIA_RATE_LIMITED':unavailable?'MEDIA_SERVER_UNAVAILABLE':safeCode(error);
        const terminal=isAuth(error) || asset.attempts+1>=((limited||unavailable)?MEDIA_TRANSIENT_ATTEMPTS:3) || /(?:URL_INVALID|TYPE_INVALID|TOO_LARGE|INVALID_JPEG|IMAGE_INVALID|DECODE|DIMENSIONS)/.test(code);
        await atomic(async db=>{
          const at=stamp(),backoff=60000*2**asset.attempts;
          const retryAt=after(at,(limited||unavailable)?Math.max(delayFor(error),backoff):backoff);
          await db.query('UPDATE ad_provider_assets SET status=$3,last_error=$4,available_at=$5,updated_at=$6 WHERE job_id=$1 AND asset_key=$2',[run.job_id,asset.asset_key,terminal?'error':'retry',code,retryAt,at]);
          // A media host restriction pauses this source instead of trying another image/IP immediately.
          if(limited)await db.query('UPDATE ad_provider_runs SET next_poll_at=$2,last_error=$3,updated_at=$4 WHERE job_id=$1',[run.job_id,retryAt,code,at]);
          if(isAuth(error)) {
            await db.query("UPDATE ad_provider_assets SET status='error',last_error='MEDIA_SOURCE_ACCESS_DENIED',updated_at=$2 WHERE job_id=$1 AND status IN ('pending','retry')",[run.job_id,at]);
            await db.query('UPDATE ad_provider_runs SET coverage_denied=TRUE,last_error=$2,updated_at=$3 WHERE job_id=$1',[run.job_id,safeCode(error),at]);
          }
        });
        if(limited || isAuth(error))break;
      }
    }
    return atomic(async db=>{
      const at=stamp();
      await db.query(`UPDATE ad_provider_assets SET status='error',last_error=COALESCE(last_error,'MEDIA_RETRY_EXHAUSTED'),
        updated_at=$2 WHERE job_id=$1 AND status='retry' AND attempts>=${mediaAttemptLimitSql} AND available_at<=$2`,[run.job_id,at]);
      return {...await finish(db,run,at),...diagnostics};
    });
  }
  return {status:'idle'};
}

export async function getProviderStatus(pool,{env=process.env,now=new Date()}={}) {
  const config=providerConfig(env),enabled=config.mode==='apify';
  const policy=await getAdLifecyclePolicy(pool),window=liveAdWindow(now,policy);
  const [budget,runs]=await Promise.all([
    pool.query('SELECT reserved_usd,starts FROM ad_provider_budget WHERE day=$1',[dayAt(now,policy.timezone)]),
    pool.query(`WITH latest AS (
      SELECT DISTINCT ON(j.brand) r.*,j.brand,j.source_json->>'page_id' page_id,j.created_at queued_at
      FROM ad_provider_runs r JOIN monitored_ad_cloud_jobs j ON j.id=r.job_id ORDER BY j.brand,r.created_at DESC,r.job_id DESC
    ), visible AS (
      SELECT a.analysis_json->>'page_id' page_id,
        array_agg(DISTINCT a.analysis_json->>'ad_id' ORDER BY a.analysis_json->>'ad_id') ids
      FROM ad_visual_lifecycle a WHERE ${activeVisualSql} GROUP BY a.analysis_json->>'page_id'
    ) SELECT r.*,t.ads,t.assets,t.captured,t.pending,t.missing,t.errors,
      CASE WHEN r.state='complete' AND r.coverage_complete AND r.source_exhausted
        AND NOT r.coverage_denied AND NOT r.limit_reached AND r.rows_rejected=0
        AND r.expected_ads=t.ads AND t.non_active=0 AND t.captured=t.assets
        AND r.created_at BETWEEN $1 AND $2 AND r.finished_at<=$3
        AND NOT EXISTS (SELECT 1 FROM ad_cloud_jobs j WHERE j.source_json->>'page_id'=r.page_id
          AND j.status NOT IN ('imported','skipped') AND (j.created_at,j.id)>(r.queued_at,r.job_id))
        THEN COALESCE(t.ids,'{}'::text[])=COALESCE(v.ids,'{}'::text[]) END list_matches_latest_scan
      FROM latest r LEFT JOIN visible v ON v.page_id=r.page_id
      CROSS JOIN LATERAL (SELECT count(DISTINCT ad_id)::int ads,count(*)::int assets,
        count(*) FILTER(WHERE status='captured')::int captured,count(*) FILTER(WHERE status IN ('pending','retry'))::int pending,
        count(*) FILTER(WHERE status='missing')::int missing,count(*) FILTER(WHERE status='error')::int errors,
        count(*) FILTER(WHERE payload->>'ad_status' IS DISTINCT FROM 'active' OR page_id<>r.page_id) non_active,
        array_agg(DISTINCT ad_id ORDER BY ad_id) ids FROM ad_provider_assets WHERE job_id=r.job_id) t
      ORDER BY r.brand`,[...window,now])
  ]);
  return {provider:'apify',enabled,configured:enabled && config.configured,code:config.code,
    message:!enabled?'Reklam sağlayıcısı seçilmedi.':!config.configured?'Reklam sağlayıcısı için bağlantı ve harcama sınırı bekleniyor.':'Reklamlar sağlayıcıdan buluta aktarılır; kapsam ve eksik görseller ayrıca izlenir.',
    daily_budget_usd:config.dailyBudgetUsd,reserved_today_usd:Number(budget.rows[0]?.reserved_usd || 0),starts_today:budget.rows[0]?.starts || 0,
    runs:runs.rows.map(r=>({job_id:r.job_id,brand:r.brand,page_id:r.page_id,state:r.state,ads:r.ads,assets:r.assets,captured:r.captured,pending:r.pending,missing:r.missing,errors:r.errors,
      rows_imported:r.rows_imported,rows_rejected:r.rows_rejected,source_exhausted:r.source_exhausted,coverage_complete:r.state==='complete'&&r.coverage_complete,limit_reached:r.limit_reached,
      expected_ads:r.expected_ads,list_matches_latest_scan:r.list_matches_latest_scan,
      count_state:r.count_state,count_last_error:r.count_last_error,no_items_reported:r.no_items_reported,created_at:r.created_at,finished_at:r.finished_at,
      coverage_reasons:providerCoverageReasons(r,r),last_error:r.last_error,updated_at:r.updated_at}))};
}
