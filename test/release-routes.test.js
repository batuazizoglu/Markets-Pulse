import {after, before, beforeEach, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {compileFunction} from 'node:vm';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {registerAuth} from '../src/auth.js';
import {requireUserMutationOrigin,withAdminUserTransaction} from '../src/admin-users.js';
import {requireOperationalAdmin} from '../src/operational-access.js';
import {checkedSource,RELEASE_KEY} from '../src/release-email.js';
import {productionScope,releaseStatus,ZONE} from '../src/release-report.js';

const fixture='synthetic-release';
const date=(new Date().getUTCFullYear()+2)+'-12-20';
const plan={date, audience:'active-users', count:2};
let db,server,base,configured;

before(async () => {
  db=new PGlite();
  await db.exec(SCHEMA_SQL);
  for (const [id,role] of [[1,'admin'],[2,'standard']]) {
    await db.query(`INSERT INTO app_users(id,first_name,last_name,email,username,password_hash,role,must_change_password)
      VALUES ($1,'Test','User',$2,$3,'unused',$3,FALSE)`,[id,role+'@example.test',role]);
    const hash=createHash('sha256').update('session-'+id).digest('hex');
    await db.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,NOW()+INTERVAL '1 day')",[hash,id]);
  }
  const app=express();
  app.use(express.json({limit:'1mb'}));
  registerAuth(app,db,'/unused');

  // Keep the private EML outside the repo. Only the exact synthetic marker
  // substitutes the approved document. Invalid files use the real validator.
  const code=(await readFile(new URL('../src/release-routes.js',import.meta.url),'utf8'))
    .replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
  const deps={
    randomBytes,requireUserMutationOrigin,withAdminUserTransaction,requireOperationalAdmin,
    RELEASE_KEY,productionScope,releaseStatus,ZONE,
    checkedSource:source=>source===fixture?source:checkedSource(source),
    renderRelease:source=>{assert.equal(source,fixture);return {htmlContent:'<p>Preview</p>'}}
  };
  const register=compileFunction(code+'\nreturn registerReleaseRoutes;',Object.keys(deps))(...Object.values(deps));
  register(app,db,{configured:()=>configured,scope:'prod-test'});
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
beforeEach(async () => {
  configured=true;
  await db.exec('TRUNCATE release_reports, report_runs CASCADE');
});
after(async () => {
  if(server)await new Promise(resolve=>server.close(resolve));
  await db?.close();
});

async function request(path,{actor=1,body,origin=base}={}) {
  const response=await fetch(base+'/api/reports/releases/market-share'+path,{
    method:body===undefined?'GET':'POST',
    headers:{origin,'content-type':'application/json',...(actor?{cookie:'mp_session=session-'+actor}:{})},
    body:JSON.stringify(body)
  });
  const data=response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
  return {status:response.status,data,headers:response.headers};
}
const publish=()=>request('/publish',{body:{source:fixture}});
const records=async()=> (await db.query('SELECT * FROM release_reports')).rows;
async function noDeliveries() {
  for (const table of ['release_report_deliveries','report_runs'])
    assert.deepEqual((await db.query('SELECT * FROM '+table)).rows,[]);
}

test('authenticated readers can preview only; admin mutations also require same-origin requests',async () => {
  for (const path of ['','/available','/status']) assert.equal((await request(path,{actor:null})).status,401);
  assert.equal((await request('/status',{actor:2})).status,403);
  for (const path of ['/publish','/schedule','/cancel']) {
    const body={source:fixture,...plan};
    assert.equal((await request(path,{actor:null,body})).status,401);
    assert.equal((await request(path,{actor:2,body})).status,403);
    assert.equal((await request(path,{body,origin:'https://other.example.test'})).status,403);
  }
  assert.deepEqual(await records(),[]);
  await noDeliveries();
});

test('unapproved mail cannot be published; the approved report cannot be overwritten',async () => {
  const bad=await request('/publish',{body:{source:'Subject: Not approved\r\n\r\nPrivate body'}});
  assert.equal(bad.status,400);
  assert.doesNotMatch(JSON.stringify(bad.data),/Private body/);
  assert.deepEqual((await request('/available',{actor:2})).data,{available:false});
  assert.equal((await request('',{actor:2})).status,404);
  assert.equal((await publish()).status,200);
  const initial=await records();
  assert.equal(initial.length,1);
  assert.equal(initial[0].scheduled_at,null);
  assert.equal((await publish()).status,409);
  assert.deepEqual(await records(),initial);
  await noDeliveries();
});

test('preview, availability and admin status reads do not create or start deliveries',async () => {
  await publish();
  const initial=await records();
  assert.deepEqual((await request('/available',{actor:2})).data,{available:true});
  const preview=await request('',{actor:2});
  assert.equal(preview.status,200);
  assert.equal(preview.data,'<p>Preview</p>');
  assert.match(preview.headers.get('content-security-policy'),/default-src 'none'/);
  assert.match(preview.headers.get('cache-control'),/no-store/);
  const {data}=await request('/status');
  assert.equal(data.can_schedule,true);
  assert.equal(data.total,2);
  assert.doesNotMatch(JSON.stringify(data),/@example|synthetic-release|media_id/);
  for (const path of ['/publish','/schedule','/cancel']) assert.equal((await request(path)).status,404);
  assert.deepEqual(await records(),initial);
  await noDeliveries();
});

test('scheduling rejects a stale audience, wrong target, past day or disabled transport',async () => {
  await publish();
  const schedule=options=>request('/schedule',{body:{...plan,...options}});
  assert.equal((await schedule({count:1})).status,409);
  assert.equal((await schedule({audience:'other'})).status,400);
  assert.equal((await schedule({date:'2000-12-20'})).status,400);
  configured=false;
  assert.equal((await request('/status')).data.can_schedule,false);
  assert.equal((await schedule({})).status,409);
  assert.equal((await records())[0].scheduled_at,null);
  await noDeliveries();
});

test('only one future Famagusta noon is booked; cancellation must match the pending schedule',async () => {
  await publish();
  const schedule=()=>request('/schedule',{body:plan});
  const attempts=await Promise.all([schedule(),schedule()]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const scheduled_at=date+'T10:00:00.000Z';
  assert.deepEqual(attempts.find(r=>r.status===200).data,{scheduled_at,timezone:'Asia/Famagusta'});
  const {data}=await request('/status');
  assert.equal(data.status,'scheduled');
  assert.equal(data.scheduled_at,scheduled_at);
  assert.equal(data.can_schedule,false);
  const cancel=instant=>request('/cancel',{body:{scheduled_at:instant}});
  assert.equal((await cancel(date+'T09:00:00.000Z')).status,409);
  assert.equal((await request('/status')).data.status,'scheduled');
  assert.deepEqual((await cancel(scheduled_at)).data,{cancelled:true});
  assert.equal((await cancel(scheduled_at)).status,409);
  assert.equal((await request('/status')).data.status,'ready');
  const [stored]=await records();
  assert.equal(stored.scheduled_at,null);
  assert.equal(stored.scope,null);
  await noDeliveries();
});
