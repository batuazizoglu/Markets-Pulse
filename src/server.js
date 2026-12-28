import {registerBthkRoutes} from './bthk.js';
import express from 'express';
import cron from 'node-cron';
import path from 'path';
import { fileURLToPath } from 'url';
import { initDb, pool } from './db.js';
import { scanAll } from './scanner.js';
import { buildMarketPulse } from './intelligence.js';
import {buildCompetitiveTrends} from './competitive-trends.js';
import {competitiveWindow,loadCompetitiveChanges} from './competitive-changes.js';
import {dailyComparisonRow} from './daily-comparison.js';
import {requireOperationalAdmin,requireAdminForRefresh,reportStatusForUser} from './operational-access.js';
import {createBenchmarkSnapshotStore} from './benchmark-snapshot.js';
import {configureCatalogCloud,catalogRecoveryPending} from './catalog-cloud.js';
import { configureMobileSnapshots, KKTCELL_SOURCES, getKktcellCatalog, warmKktcellCatalog } from './kktcell-benchmark.js';
import { currentBenchmark } from './live-benchmark.js';
import { ENGINE_VERSION } from './comparable-engine.js';
import { persistBenchmarkHistory, buildBenchmarkHistoryPayload } from './benchmark-history.js';
import { generateReportPdf } from './report-render.js';
import { generateEvidencePack } from './evidence-pack.js';
import { getReportEmailStatus, sendPreparedEmail, sendReportEmail } from './report-email.js';
import { sendPersonalReportEmail } from './manual-report-email.js';
import {deliverGsmChangeNotification,deliverPendingGsmChangeNotifications,getGsmEmailFailureDiagnostics,queueGsmChangeNotification,queueUnnotifiedGsmChanges,recoverEmptyAttachmentNotifications} from './gsm-change-email.js';
import { getHomeInternetMarket, loadHomeInternetChanges, scanHomeInternet, HOME_INTERNET_SOURCES } from './home-internet.js';
import {sendHomeInternetMarket} from './home-internet-http.js';
import {localChrome} from './local-chrome-broker.js';
import {getProviderStatus} from './ad-provider-worker.js';
import { registerAuth, bootstrapInitialUsers } from './auth.js';
import { registerEvidenceRoutes } from './evidence-archive.js';
import { reportDays } from './report-data.js';
import {registerSocialWatchRoutes} from './social-watch.js';
import {registerAdVisualRoutes,getAdVisuals} from './ad-visual.js';
import {createCloudWorker,getCloudStatus,registerCloudRoutes} from './ad-cloud.js';
import {registerReleaseImages} from './release-email.js';
import {registerReleaseRoutes} from './release-routes.js';
import {productionScope,runReleaseDispatch} from './release-report.js';
import {registerReportMediaRoutes} from './report-ad-media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({limit:'1mb'}));

// Railway needs a public readiness probe; application data stays behind auth.
app.get('/api/health', async (req,res)=>{
  res.set('Cache-Control','no-store');
  try { await pool.query('SELECT 1'); res.json({ok:true,now:new Date().toISOString()}); }
  catch { res.status(503).json({ok:false}); }
});

registerReportMediaRoutes(app,pool);
registerReleaseImages(app,pool);
localChrome.register(app);
registerAuth(app,pool,path.join(__dirname,'..','public'));
const releaseMailReady=()=>Boolean(process.env.REPORT_EMAIL_FROM&&(process.env.BREVO_API_KEY||process.env.SMTP_HOST));
registerReleaseRoutes(app,pool,{configured:releaseMailReady});
const bthk=registerBthkRoutes(app,pool,{mail:sendPreparedEmail});
registerSocialWatchRoutes(app,pool,HOME_INTERNET_SOURCES);
registerAdVisualRoutes(app,pool,HOME_INTERNET_SOURCES,{cloudStatus:()=>getCloudStatus(pool,{sources:HOME_INTERNET_SOURCES})});
registerCloudRoutes(app,pool,HOME_INTERNET_SOURCES);

const localMidnightSql = `(date_trunc('day', NOW() AT TIME ZONE 'Asia/Famagusta') AT TIME ZONE 'Asia/Famagusta')`;
const latestPackagesSql = `SELECT p.id,p.identity_base,p.current_name,p.first_seen_at,p.last_seen_at,p.active,p.missing_count,p.last_position,
  s.slug source_slug,s.name source_name,s.url source_url,
  v.captured_at,v.name,v.data_gb,v.bonus_data_gb,v.local_tr_minutes,v.international_minutes,v.sms,v.validity_days,v.red_passport_days,v.price_try,v.extras_json
  FROM products p JOIN sources s ON s.id=p.source_id
  LEFT JOIN LATERAL (SELECT * FROM product_versions v2 WHERE v2.product_id=p.id ORDER BY v2.captured_at DESC,v2.id DESC LIMIT 1) v ON TRUE`;

const benchmarkSnapshots=createBenchmarkSnapshotStore(pool);
async function buildCurrentBenchmark(force=false,{persist=true,display=false}={}){
  const benchmark=await currentBenchmark(pool,{refresh:force});
  const sourcesHealthy=benchmark.kktcell_sources.length>0&&benchmark.kktcell_sources.every(s=>s.ok);
  let history_capture={persisted:false,reason:null};
  if(persist){
    if(!sourcesHealthy) history_capture={persisted:false,reason:'KKTCELL source health is not fully green'};
    else if(!benchmark.total_matches) history_capture={persisted:false,reason:'No comparable SKU matches'};
    else history_capture=await persistBenchmarkHistory(pool,benchmark);
  }
  if(history_capture.persisted)await benchmarkSnapshots.save(benchmark);
  // Only the interactive view can request a dated, separate historical copy.
  // Never send retained offers into live scoring, reports or history.
  const last_verified=display&&!sourcesHealthy?await benchmarkSnapshots.read(benchmark):null;
  return {...benchmark,history_capture,...(last_verified?{last_verified}:{})};
}

async function captureBenchmarkHistory(forceCatalog=false){
  const benchmark=await buildCurrentBenchmark(forceCatalog,{persist:true});
  console.log('[benchmark-history]',JSON.stringify({
    persisted:benchmark.history_capture?.persisted||false,
    bucket_at:benchmark.history_capture?.bucket_at||null,
    engine_version:benchmark.engine_version,mode:benchmark.mode,
    matches:benchmark.total_matches,secondary_matches:benchmark.secondary_matches.length,
    catalogs:benchmark.kktcell_sources.map(s=>({slug:s.slug,ok:s.ok,rows:s.parsed_count,core:s.core_count,transport:s.transport,observed_at:s.observed_at})),
    matching:benchmark.matching,
    segments:benchmark.segment_scores.map(s=>({segment:s.segment,score:s.score,level:s.level,matches:s.match_count,reason:s.score==null?s.rationale:null})),
    overall_score:benchmark.overall_score?.score??null,
    reason:benchmark.history_capture?.reason||null
  }));
  return benchmark;
}

async function logReportRun(data){
  try{
    await pool.query(`INSERT INTO report_runs(report_type,period_start,period_end,trigger_type,delivery_status,recipients,sent_at,file_name,file_size_bytes,error,meta_json)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,[
      data.report_type,data.period_start||null,data.period_end||null,data.trigger_type||'manual',data.delivery_status||'generated',
      data.recipients||null,data.sent_at||null,data.file_name||null,data.file_size_bytes||null,data.error||null,JSON.stringify(data.meta_json||{})
    ]);
  }catch(e){console.error('report run logging failed',e)}
}

async function scheduledReportEmail(type){
  const status=getReportEmailStatus();
  if(!status.configured){console.log('[report-email]',type,'skipped: email not configured');return;}
  try{
    const result=await sendReportEmail(pool,type,{days:type==='daily'?1:7});
    await logReportRun({report_type:type,period_start:result.ctx.period_start,period_end:result.ctx.period_end,trigger_type:'scheduled',delivery_status:'sent',recipients:result.recipients,sent_at:new Date(),file_size_bytes:result.total_bytes,meta_json:{subject:result.subject,message_id:result.message_id}});
    console.log('[report-email]',type,'sent',result.recipients.join(','));
  }catch(e){
    await logReportRun({report_type:type,trigger_type:'scheduled',delivery_status:'error',error:e?.message||String(e)});
    console.error('[report-email]',type,'failed',e);
  }
}

async function scanGsmAndNotify(trigger='scheduled'){
  const scan=await scanAll();
  if(scan.skipped)return scan;
  try{
    const scanIds=(scan.sources||[]).map(source=>source.scan_id).filter(Boolean);
    const queued=await queueGsmChangeNotification(pool,scanIds,{trigger});
    const delivery=queued.batch_key&&queued.status==='pending'
      ?await deliverGsmChangeNotification(pool,queued.batch_key,{sendEmail:sendPreparedEmail})
      :queued;
    console.log('[gsm-change-email]',JSON.stringify({trigger,scan_ids:scanIds,status:delivery.status,change_count:delivery.change_count||queued.change_count||0,recipient_count:delivery.recipient_count||0}));
    return {...scan,notification:delivery};
  }catch(error){
    const message=error?.message||String(error);
    console.error('[gsm-change-email]',JSON.stringify({trigger,status:'error',error:message}));
    return {...scan,notification:{status:'error',delivered:false,error:message}};
  }
}

app.get('/api/market-pulse', async (req,res,next)=>{try{
  const days=Math.max(1,Math.min(180,parseInt(req.query.days||'30',10)||30));
  res.json(await buildMarketPulse(pool,days));
}catch(e){next(e)}});

app.get('/api/competitive-trends', async (req,res,next)=>{try{
  const days=Number(req.query.days||30),now=new Date();
  const end=req.query.end?new Date(String(req.query.end)):now;
  if(![7,30,90].includes(days)||!Number.isFinite(+end)||+end>+now){
    return res.status(400).json({error:'Geçerli bir dönem seçin.'});
  }
  res.set('Cache-Control','private, no-store');
  res.json(await buildCompetitiveTrends(pool,{days,now:end}));
}catch(e){next(e)}});

app.get('/api/home-internet',requireAdminForRefresh, async (req,res,next)=>{try{
  const refresh=req.query.refresh==='1';
  const days=Math.max(1,Math.min(180,parseInt(req.query.days||'30',10)||30));
  res.set('Cache-Control','private, no-store');
  await sendHomeInternetMarket(req,res,await getHomeInternetMarket(pool,{refresh,days}));
}catch(e){next(e)}});

app.post('/api/home-internet/scan',requireOperationalAdmin, async (req,res,next)=>{try{
  const scan=await scanHomeInternet(pool);
  res.json({scan,market:await getHomeInternetMarket(pool)});
}catch(e){next(e)}});

app.get('/api/home-internet/changes', async (req,res,next)=>{try{
  const days=Math.max(1,Math.min(180,parseInt(req.query.days||'30',10)||30));
  const bounds=competitiveWindow(days);
  const rows=await loadHomeInternetChanges(pool,{start:bounds.window_start,end:bounds.window_end});
  res.set('Cache-Control','private, no-store');
  res.json({generated_at:bounds.window_end,days:bounds.window_days,...bounds,rows});
}catch(e){next(e)}});

app.get('/api/kktcell-catalog',requireAdminForRefresh, async (req,res,next)=>{try{
  const force=req.query.refresh==='1';
  const catalog=await getKktcellCatalog(force);
  res.json({generated_at:new Date(catalog.at).toISOString(),sources:catalog.sources,error:catalog.error,products:catalog.rows,retained_products:catalog.retained_rows||[]});
}catch(e){next(e)}});

app.get('/api/benchmark',requireAdminForRefresh, async (req,res,next)=>{try{
  const force=req.query.refresh==='1';
  res.set('Cache-Control','private, no-store');
  res.json(await buildCurrentBenchmark(force,{persist:true,display:true}));
}catch(e){next(e)}});

app.get('/api/benchmark-history', async (req,res,next)=>{try{
  const days=Math.max(1,Math.min(180,parseInt(req.query.days||'90',10)||90));
  const queryDays=Math.min(182,Math.max(days+2,92));
  const r=await pool.query(`SELECT bucket_at,captured_at,segment,score,level,confidence,match_count,
    kktcell_advantage_count,telsim_advantage_count,parity_count,avg_value_gap_pct,avg_match_score,rationale,details_json
    FROM competitive_position_history
    WHERE bucket_at >= NOW()-($1::text||' days')::interval AND details_json->>'engine_version'=$2
    ORDER BY segment,bucket_at`,[queryDays,ENGINE_VERSION]);
  res.json({...buildBenchmarkHistoryPayload(r.rows,days),engine_version:ENGINE_VERSION,history_note:'Motor geçişinden önceki skorlar korunur; bu grafik yalnız v2.4 canlı motorun skorlarını gösterir.'});
}catch(e){next(e)}});

app.get('/api/summary', async (req,res,next)=>{try{
  const src=await pool.query(`SELECT s.*,
    (SELECT started_at FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) last_checked_at,
    (SELECT status FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) last_status,
    (SELECT http_status FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) http_status,
    (SELECT response_ms FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) response_ms,
    (SELECT parsed_count FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) parsed_count,
    (SELECT error FROM scans sc WHERE sc.source_id=s.id ORDER BY sc.id DESC LIMIT 1) last_error,
    (SELECT detected_at FROM changes c WHERE c.source_id=s.id ORDER BY c.id DESC LIMIT 1) last_change_at,
    (SELECT COUNT(*)::int FROM products p WHERE p.source_id=s.id AND p.active=TRUE) active_products
    FROM sources s ORDER BY s.id`);
  const {rows:[bounds]}=await pool.query(`SELECT NOW() window_end,NOW()-INTERVAL '24 hours' day_start,${localMidnightSql} today_start`);
  const recent=await loadCompetitiveChanges(pool,{start:new Date(Math.min(+new Date(bounds.day_start),+new Date(bounds.today_start))),end:bounds.window_end});
  const changes24h=recent.filter(change=>+new Date(change.detected_at)>=+new Date(bounds.day_start)).length;
  const changesToday=recent.filter(change=>+new Date(change.detected_at)>=+new Date(bounds.today_start)).length;
  const ap=await pool.query('SELECT COUNT(*)::int c FROM products WHERE active=TRUE');
  res.json({generated_at:new Date().toISOString(),sources:src.rows,active_products:ap.rows[0].c,changes_24h:changes24h,changes_today:changesToday});
}catch(e){next(e)}});

app.get('/api/packages', async (req,res,next)=>{try{
  const params=[]; let where='';
  if(req.query.source){params.push(req.query.source);where='WHERE s.slug=$1'}
  res.json((await pool.query(`${latestPackagesSql} ${where} ORDER BY s.id,p.active DESC,v.price_try ASC NULLS LAST,p.current_name`,params)).rows);
}catch(e){next(e)}});

app.get('/api/comparison', async (req,res,next)=>{try{
  const r=await pool.query(`SELECT
    p.id,p.active,p.current_name,s.slug source_slug,s.name source_name,s.url source_url,
    cur.id current_version_id,cur.captured_at current_captured_at,cur.name current_name_version,
    cur.data_gb current_data_gb,cur.bonus_data_gb current_bonus_data_gb,cur.local_tr_minutes current_local_tr_minutes,
    cur.international_minutes current_international_minutes,cur.sms current_sms,cur.validity_days current_validity_days,cur.price_try current_price_try,
    prev.id previous_version_id,prev.captured_at previous_captured_at,prev.name previous_name,
    prev.data_gb previous_data_gb,prev.bonus_data_gb previous_bonus_data_gb,prev.local_tr_minutes previous_local_tr_minutes,
    prev.international_minutes previous_international_minutes,prev.sms previous_sms,prev.validity_days previous_validity_days,prev.price_try previous_price_try,
    to_jsonb(cur) _current_observation,to_jsonb(prev) _previous_observation
    FROM products p
    JOIN sources s ON s.id=p.source_id
    JOIN LATERAL (SELECT * FROM product_versions v WHERE v.product_id=p.id ORDER BY v.captured_at DESC,v.id DESC LIMIT 1) cur ON TRUE
    LEFT JOIN LATERAL (SELECT * FROM product_versions v WHERE v.product_id=p.id AND v.captured_at < ${localMidnightSql} ORDER BY v.captured_at DESC,v.id DESC LIMIT 1) prev ON TRUE
    WHERE p.active=TRUE OR p.last_seen_at >= ${localMidnightSql}
    ORDER BY s.id,cur.price_try ASC NULLS LAST,cur.name`);
  const rows=r.rows.map(dailyComparisonRow);
  res.json({generated_at:new Date().toISOString(),cutoff:'local-midnight-Asia/Famagusta',rows});
}catch(e){next(e)}});

app.get('/api/value-index', async (req,res,next)=>{try{
  const r=await pool.query(`SELECT p.id,p.current_name,s.slug source_slug,s.name source_name,
    v.captured_at,v.name,v.data_gb,v.price_try,
    CASE WHEN v.price_try>0 AND v.data_gb>0 THEN ROUND((v.data_gb/v.price_try*100)::numeric,2) END gb_per_100tl,
    CASE WHEN v.price_try>0 AND v.data_gb>0 THEN ROUND((v.price_try/v.data_gb)::numeric,2) END tl_per_gb
    FROM products p JOIN sources s ON s.id=p.source_id
    JOIN LATERAL (SELECT * FROM product_versions v2 WHERE v2.product_id=p.id ORDER BY v2.captured_at DESC,v2.id DESC LIMIT 1) v ON TRUE
    WHERE p.active=TRUE AND v.price_try>0 AND v.data_gb>0
    ORDER BY (v.data_gb/v.price_try) DESC, v.price_try ASC`);
  res.json(r.rows.map((x,i)=>({...x,rank:i+1})));
}catch(e){next(e)}});

app.get('/api/timeline', async (req,res,next)=>{try{
  const window=competitiveWindow(parseInt(req.query.days||'30',10));
  res.json(await loadCompetitiveChanges(pool,{start:window.window_start,end:window.window_end}));
}catch(e){next(e)}});

app.get('/api/changes', async (req,res,next)=>{try{
  const limit=Math.max(1,Math.min(250,parseInt(req.query.limit||'80',10)||80));
  const window=competitiveWindow(parseInt(req.query.days||'30',10));
  res.json(await loadCompetitiveChanges(pool,{start:req.query.days?window.window_start:undefined,end:window.window_end,limit}));
}catch(e){next(e)}});

app.get('/api/scans',requireOperationalAdmin, async (req,res,next)=>{try{
  const limit=Math.max(1,Math.min(250,parseInt(req.query.limit||'30',10)||30));
  const r=await pool.query(`SELECT sc.*,s.slug source_slug,s.name source_name,s.url source_url FROM scans sc JOIN sources s ON s.id=sc.source_id ORDER BY sc.id DESC LIMIT $1`,[limit]);
  res.json(r.rows);
}catch(e){next(e)}});

app.get('/api/product/:id/history', async (req,res,next)=>{try{
  res.json((await pool.query(`SELECT * FROM product_versions WHERE product_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 200`,[req.params.id])).rows);
}catch(e){next(e)}});

registerEvidenceRoutes(app,pool);

app.get('/api/reports/status', async (req,res,next)=>{try{
  res.json(await reportStatusForUser(pool,req.appUser,getReportEmailStatus()));
}catch(e){next(e)}});

app.get('/api/reports/:type/download', async (req,res,next)=>{try{
  const type=String(req.params.type||'');
  if(!['daily','weekly','monthly','telsim7','evidence','home','fwa'].includes(type)) return res.status(400).json({error:'Unknown report type'});
  const result=type==='evidence'?await generateEvidencePack(pool,{days:7}):await generateReportPdf(pool,type,{days:reportDays(type)});
  await logReportRun({report_type:type,period_start:result.ctx.period_start,period_end:result.ctx.period_end,trigger_type:'manual',delivery_status:'generated',file_name:result.fileName,file_size_bytes:result.buffer.length,meta_json:{download:true}});
  const payload=Buffer.isBuffer(result.buffer)?result.buffer:Buffer.from(result.buffer);res.set('Content-Type',result.contentType);res.set('Content-Disposition','attachment; filename="'+result.fileName+'"');res.set('Content-Length',String(payload.length));res.set('Cache-Control','no-store');res.end(payload);
}catch(e){next(e)}});

app.post('/api/reports/:type/email', async (req,res,next)=>{try{
  const type=String(req.params.type||'');
  if(!['daily','weekly','monthly','telsim7','evidence','home','fwa'].includes(type)) return res.status(400).json({error:'Unknown report type'});
  const result=await sendPersonalReportEmail(pool,type,req.appUser?.email,{days:reportDays(type)});
  await logReportRun({report_type:type,period_start:result.ctx.period_start,period_end:result.ctx.period_end,trigger_type:'manual',delivery_status:'sent',recipients:result.recipients,sent_at:new Date(),file_size_bytes:result.total_bytes,meta_json:{subject:result.subject,message_id:result.message_id,recipient_mode:'manual-user',user_id:req.appUser?.id||null}});
  res.json({ok:true,recipients:result.recipients,delivery_to:result.delivery_to,subject:result.subject,message_id:result.message_id,total_bytes:result.total_bytes});
}catch(e){
  const status=e?.code==='PERSONAL_EMAIL_REQUIRED'?400:e?.code==='EMAIL_NOT_CONFIGURED'?503:e?.code==='ATTACHMENT_TOO_LARGE'?413:500;
  await logReportRun({report_type:req.params.type,trigger_type:'manual',delivery_status:'error',error:e?.message||String(e),meta_json:{recipient_mode:'manual-user',user_id:req.appUser?.id||null}});
  res.status(status).json({error:e?.message||String(e),code:e?.code||null});
}});

app.post('/api/scan',requireOperationalAdmin, async (req,res,next)=>{try{res.json(await scanGsmAndNotify('manual'))}catch(e){next(e)}});

app.use('/api',(req,res)=>res.status(404).json({error:'Not found'}));
app.use(express.static(path.join(__dirname,'..','public')));
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'..','public','index.html')));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:err?.message||String(err)})});

const port=Number(process.env.PORT||3000);
await initDb();
if(productionScope()){
  configureCatalogCloud(pool,KKTCELL_SOURCES);
  configureMobileSnapshots(pool);
}
await bootstrapInitialUsers(pool);
app.listen(port,()=>console.log(`Markets Pulse / Telsim Watch listening on ${port}`));
{
  const es=getReportEmailStatus();
  console.log('[report-email-config]',JSON.stringify({
    delivery_mode:es.delivery_mode,
    api_configured:es.api_configured,
    smtp_configured:es.smtp_configured,
    brevo_api_key_present:Boolean(String(process.env.BREVO_API_KEY||'').trim()),
    brevo_api_key_length:String(process.env.BREVO_API_KEY||'').trim().length,
    recipients:es.recipients.length,
    from:es.from
  }));
}
const timezone=process.env.TZ||'Asia/Famagusta';
if (bthk.auto) cron.schedule('15 9 * * *',()=>bthk.check().catch(()=>console.warn('[bthk] günlük kontrol tamamlanamadı')),{timezone:'Asia/Famagusta'});
const schedule=process.env.SCAN_CRON || '0 * * * *';
cron.schedule(schedule,()=>scanGsmAndNotify('scheduled').catch(e=>console.error('scheduled scan failed',e)),{timezone});
cron.schedule('20,40 * * * *',async()=>{
  try{if(await catalogRecoveryPending())await captureBenchmarkHistory(true)}
  catch{console.warn('[catalog-cloud] recovery unavailable')}
},{timezone});
cron.schedule('5 * * * *',()=>captureBenchmarkHistory(true).catch(e=>console.error('benchmark history capture failed',e)),{timezone});
cron.schedule(process.env.HOME_INTERNET_CRON||'12 * * * *',()=>scanHomeInternet(pool).catch(e=>console.error('home internet scan failed',e)),{timezone});
cron.schedule(process.env.REPORT_DAILY_CRON||'0 8 * * *',()=>scheduledReportEmail('daily'),{timezone});
cron.schedule(process.env.REPORT_WEEKLY_CRON||'15 8 * * 1',()=>scheduledReportEmail('weekly'),{timezone});
// The one-off report is inert until an admin publishes and schedules it.
// Check at minute boundaries and on restart. DB receipts fence concurrent processes.
if(productionScope()){
  const deliverRelease=()=>runReleaseDispatch(pool,{sendEmail:sendPreparedEmail})
    .catch(()=>console.error('[release-report] dispatch unavailable'));
  cron.schedule('* * * * *',deliverRelease,{timezone:'Asia/Famagusta'});
  deliverRelease();
}

const adCloudTick=createCloudWorker(pool,HOME_INTERNET_SOURCES);
const runAdCloud=()=>adCloudTick().catch(()=>console.error('[ad-cloud-worker] database unavailable'));
setInterval(runAdCloud,60000).unref();
setTimeout(runAdCloud,15000);
const retryGsmChangeEmail=()=>recoverEmptyAttachmentNotifications(pool)
  .then(repaired=>{if(repaired.length)console.log('[gsm-change-email-repair]',JSON.stringify({reason:'brevo_empty_attachment',batches:repaired}));return queueUnnotifiedGsmChanges(pool)})
  .then(recovered=>deliverPendingGsmChangeNotifications(pool,{sendEmail:sendPreparedEmail})
    .then(results=>({recovered,results})))
  .then(({recovered,results})=>{if(recovered.queued||results.length)console.log('[gsm-change-email-retry]',JSON.stringify({recovered:{status:recovered.status,batch_key:recovered.batch_key||null,change_count:recovered.change_count||0},deliveries:results.map(result=>({batch_key:result.batch_key,status:result.status,attempt_count:result.attempt_count||null}))}))})
  .catch(error=>console.error('[gsm-change-email-retry]',error?.message||String(error)));
setInterval(retryGsmChangeEmail,60000).unref();
setTimeout(retryGsmChangeEmail,20000);
setTimeout(()=>getGsmEmailFailureDiagnostics(pool)
  .then(failures=>{if(failures.length)console.log('[gsm-change-email-failures]',JSON.stringify({failures}))})
  .catch(()=>console.error('[gsm-change-email-failures] diagnostics unavailable')),10000);
setTimeout(()=>Promise.all([getAdVisuals(pool,{limit:1}),getAdVisuals(pool,{limit:1,view:'archive'})])
  .then(([data,archive])=>console.log('[ad-live-visibility]',JSON.stringify({active:data.total,archived:archive.total,pending_active_media:data.pending_media.total,max_observation_age_hours:data.visibility.max_observation_age_hours})))
  .catch(()=>console.error('[ad-live-visibility] status unavailable')),2000);
setTimeout(()=>getProviderStatus(pool).then(data=>console.log('[ad-provider-coverage]',JSON.stringify({runs:data.runs})))
  .catch(()=>console.error('[ad-provider-coverage] status unavailable')),2500);
setTimeout(warmKktcellCatalog,1500);
setTimeout(()=>scanGsmAndNotify('startup').catch(e=>console.error('startup scan failed',e)),5000);
setTimeout(()=>captureBenchmarkHistory(false).catch(e=>console.error('startup benchmark history failed',e)),25000);
setTimeout(()=>scanHomeInternet(pool).catch(e=>console.error('startup home internet scan failed',e)),45000);
if(process.env.REPORT_SMOKE_TEST==='1'){
  setTimeout(async()=>{
    for(const type of ['daily','weekly','home','fwa']){
      try{
        const r=await generateReportPdf(pool,type,{days:type==='daily'?1:7});
        console.log('[report-smoke]',JSON.stringify({type,ok:true,file_name:r.fileName,file_size_bytes:r.buffer.length,product_count:r.ctx.home?.products?.length||0,daily_fixed_products:r.ctx.daily_home?.fixed?.products?.length||0,daily_fixed_changes:r.ctx.daily_home?.fixed?.changes?.length||0,daily_fwa_products:r.ctx.daily_home?.fwa?.products?.length||0,daily_fwa_changes:r.ctx.daily_home?.fwa?.changes?.length||0}));
      }catch(e){console.error('[report-smoke]',JSON.stringify({type,ok:false,error:e?.message||String(e)}))}
    }
  },80000);
}
