import {createHash} from 'node:crypto';
import {userTransaction,validateUserFields} from './admin-users.js';
import {RELEASE_KEY,renderRelease} from './release-email.js';

export {RELEASE_KEY};
export const ZONE='Asia/Famagusta';
const WINDOW=10*60_000;
const empty=()=>({total:0,accepted:0,skipped:0,pending:0,failed:0,unknown:0});
const digest=email=>createHash('sha256').update(RELEASE_KEY+'\n'+email).digest('hex');
function address(email){
  try{return validateUserFields({email}).email}catch{return null}
}

export function productionScope(env=process.env){
  if(env.RAILWAY_ENVIRONMENT_NAME!=='production'||!env.RAILWAY_ENVIRONMENT_ID||!env.RAILWAY_SERVICE_ID)return null;
  return env.RAILWAY_ENVIRONMENT_ID+'/'+env.RAILWAY_SERVICE_ID;
}

async function audience(client){
  const users=await client.query('SELECT id,email FROM app_users WHERE active IS TRUE AND deleted_at IS NULL ORDER BY id');
  const unique=new Map();
  for(const user of users.rows){
    const email=address(user.email);
    if(email&&!unique.has(email))unique.set(email,user.id);
  }
  return unique;
}

async function counts(db){
  const result=empty();
  const {rows}=await db.query('SELECT state,count(*)::int AS n FROM release_report_deliveries WHERE report_key=$1 GROUP BY state',[RELEASE_KEY]);
  for(const {state,n} of rows){
    result.total+=n;
    result[state==='sending'?'pending':state]+=n;
  }
  return result;
}

export async function releaseStatus(pool,{now=Date.now,scope=productionScope(),configured=false}={}){
  const {rows:[report]}=await pool.query('SELECT scheduled_at,scope,started_at,finished_at FROM release_reports WHERE report_key=$1',[RELEASE_KEY]);
  const due=report?.scheduled_at?new Date(report.scheduled_at):null;
  const stats=report?.started_at ? await counts(pool) : {...empty(),total:(await audience(pool)).size};
  let status;
  if(!report)status='missing';
  else if(!due)status='ready';
  else if(report.finished_at)status=!stats.total?'empty':stats.accepted===stats.total?'accepted':'partial';
  else if(now()>=+due+WINDOW)status='expired';
  else if(!scope||report.scope!==scope||!configured)status='unconfigured';
  else status=report.started_at?'sending':'scheduled';
  return {status,scheduled_at:due?.toISOString()||null,timezone:ZONE,...stats};
}

async function startBatch(pool,scope,now){
  // Freeze identities exactly once at dispatch time, never when the file is uploaded.
  return userTransaction(pool,async client=>{
    const {rows:[row]}=await client.query(
      'SELECT scheduled_at,started_at,source_eml,media_id FROM release_reports WHERE report_key=$1 AND scope=$2 AND finished_at IS NULL AND scheduled_at <= $3 FOR UPDATE',
      [RELEASE_KEY,scope,new Date(now())]);
    if(!row)return;
    const deadline=+new Date(row.scheduled_at)+WINDOW;
    if(!row.started_at){
      if(now()>=deadline)return;
      for(const [email,id] of await audience(client)){
        await client.query("INSERT INTO release_report_deliveries(report_key,user_id,address_digest,state) VALUES($1,$2,$3,'pending')",
          [RELEASE_KEY,id,digest(email)]);
      }
      await client.query('UPDATE release_reports SET started_at=$2 WHERE report_key=$1',[RELEASE_KEY,new Date(now())]);
    }
    return {...row,deadline};
  });
}

async function finishBatch(pool,now){
  const summary=await userTransaction(pool,async client=>{
    const {rows}=await client.query("UPDATE release_reports SET finished_at=$2 WHERE report_key=$1 AND started_at IS NOT NULL AND finished_at IS NULL AND NOT EXISTS (SELECT 1 FROM release_report_deliveries WHERE report_key=$1 AND state IN ('pending','sending')) RETURNING scheduled_at",[RELEASE_KEY,new Date(now())]);
    if(!rows.length)return;
    const stats=await counts(client);
    const status=!stats.total?'empty':stats.accepted===stats.total?'accepted':'partial';
    await client.query("INSERT INTO report_runs(report_type,period_start,period_end,trigger_type,delivery_status,recipients,sent_at,meta_json) VALUES ('Pazar Payı rehberi',$1,$2,'scheduled',$3,$4,$5,$6)",
      [rows[0].scheduled_at,new Date(now()),status,[stats.total+' kişi'],stats.accepted?new Date(now()):null,JSON.stringify({release:RELEASE_KEY,...stats})]);
    return {...stats,status};
  });
  if(summary)console.log('[release-report] completed',JSON.stringify(summary));
  return summary;
}

export async function runReleaseDispatch(pool,{scope=productionScope(),now=Date.now,sendEmail,render=renderRelease}={}){
  if(!scope||typeof sendEmail!=='function')return;
  const report=await startBatch(pool,scope,now);
  if(!report)return;
  // A crash between transport acceptance and receipt cannot safely be retried.
  await pool.query("UPDATE release_report_deliveries SET state='unknown',finished_at=$2 WHERE report_key=$1 AND state='sending' AND claimed_at<$3",
    [RELEASE_KEY,new Date(now()),new Date(now()-180000)]);
  // Close the audience after the cutoff, but allow in-flight calls their
  // normal receipt window. A later tick reconciles an abandoned last claim.
  if(now()>=report.deadline){
    await pool.query("UPDATE release_report_deliveries SET state='skipped',finished_at=$2 WHERE report_key=$1 AND state='pending'",
      [RELEASE_KEY,new Date(now())]);
    return finishBatch(pool,now);
  }
  const content=render(report.source_eml,report.media_id);
  const {rows}=await pool.query("SELECT user_id FROM release_report_deliveries WHERE report_key=$1 AND state='pending' ORDER BY user_id",[RELEASE_KEY]);
  for(const {user_id} of rows){
    if(now()>=report.deadline)break;
    // The claim is committed before the provider call. Another replica or later
    // restart may claim pending rows only, never this receipt.
    const {rows:[claim]}=await pool.query(
      "UPDATE release_report_deliveries SET state='sending',claimed_at=$3 WHERE report_key=$1 AND user_id=$2 AND state='pending' RETURNING address_digest",
      [RELEASE_KEY,user_id,new Date(now())]);
    if(!claim)continue;
    const {rows:[user]}=await pool.query('SELECT email FROM app_users WHERE id=$1 AND active IS TRUE AND deleted_at IS NULL',[user_id]);
    const email=address(user?.email);
    let state='skipped';
    if(email&&digest(email)===claim.address_digest&&now()<report.deadline){
      try{
        const result=await sendEmail(pool,{...content,recipientEmails:[email],headers:{'X-Markets-Pulse-Type':RELEASE_KEY}});
        state=result?.message_id&&result.recipient_count===1?'accepted':'unknown';
      }catch(error){
        state=error?.code==='EMAIL_NOT_CONFIGURED'||(error?.httpStatus>=400&&error.httpStatus<500)?'failed':'unknown';
      }
    }
    await pool.query("UPDATE release_report_deliveries SET state=$3,finished_at=$4 WHERE report_key=$1 AND user_id=$2 AND state='sending'",
      [RELEASE_KEY,user_id,state,new Date(now())]);
  }
  return finishBatch(pool,now);
}
