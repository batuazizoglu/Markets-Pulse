import {test,beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {registerBthkRoutes} from '../src/bthk.js';

const db=new PGlite();
const approvalHash='a'.repeat(64);
const draft={key:'2026-Q4',status:'pending',hash:approvalHash,url:'https://example.test/2026-Q4.pdf',issues:[],
  report:{year:2026,id:'Q4',key:'2026-Q4',url:'https://example.test/2026-Q4.pdf',active:[525000,475000],ports:5100,subscribers:{Lifecell:22}}};
const analysis={summary:'Örnek analiz',strengths:['Güçlü yön'],actions:[],risks:[],priorities:[]};
const env={BTHK_DAILY_ENABLED:'true',BTHK_AI_ENABLED:'true',OPENAI_API_KEY:'fake-key',BTHK_NOTIFY_ENABLED:'true',
  BTHK_NOTIFY_TO:'team@example.test, team@example.test, review@example.test'};
beforeEach(async()=>db.exec('DROP TABLE IF EXISTS bthk_operations'));
after(async()=>db.close());

async function fixture(t,{config={},fail={},repeat=false}={}){
  const calls={init:0,checks:[],approvals:[],analyses:[],mails:[],exports:[]};
  const item=structuredClone(draft);
  const monitor={
    async ensureBthkSchema(){calls.init++},
    async listBthkReports(pool,{admin}){
      if(fail.list)throw new Error('redacted private configuration');
      return admin||item.status==='approved'?[item]:[];
    },
    async checkBthkReports(pool,{prior}){
      calls.checks.push(prior.key);
      if(fail.check)throw new Error('redacted private URL');
      return {checked:1,staged:[item],unchanged:0};
    },
    async approveBthkReport(pool,key,{prior,hash,actor}){
      if(key!==item.key||hash!==item.hash||(!repeat&&item.status!=='pending')){
        throw Object.assign(new Error('private validation detail'),{status:409});
      }
      calls.approvals.push({key,previous:prior.key,hash,actor});
      item.status='approved';
      return item;
    }
  };
  const app=express();
  app.use(express.json());
  app.use((req,res,next)=>{
    const role=req.get('x-preview-user');
    if(role)req.appUser={id:role==='admin'?3:7,role};
    next();
  });
  const runner=registerBthkRoutes(app,db,{
    env:config,monitor,
    context:async(pool,report)=>({events:[],counts:{GSM:4},partial:true,key:report.key}),
    analyze:async(report,previous,context)=>{
      calls.analyses.push([report.key,previous?.key,context.counts.GSM]);
      if(fail.ai)throw new Error('BTHK_AI_CONNECTION_ERROR');
      return analysis;
    },
    mail:async(pool,options)=>{
      calls.mails.push(options);
      if(fail.mail)throw new Error('private delivery detail');
    },
    exporter:async()=>Object.fromEntries(['Pdf','Pptx'].map(format=>['bthk'+format,async(report,previous)=>{
      calls.exports.push([format,report.key,previous?.key]);
      return Buffer.from('mock-'+format);
    }]))
  });
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/api/bthk`;
  async function request(path,{role='standard',body,headers={}}={}){
    const response=await fetch(base+path,{
      method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',...(role?{'x-preview-user':role}:{}),...headers},
      body:JSON.stringify(body)
    });
    const json=response.headers.get('content-type')?.includes('application/json');
    return {status:response.status,headers:response.headers,body:json?await response.json():await response.text()};
  }
  const post=(path,body={})=>request(path,{role:'admin',body});
  return {calls,runner,request,post};
}

test('BTHK session and origin guards precede privileged work, pending data stays private',async t=>{
  const {calls,request}=await fixture(t,{config:env});
  for(const path of ['/reports','/2026-Q3/context','/2026-Q3/export/pdf']){
    assert.equal((await request(path,{role:null})).status,401);
  }
  for(const path of ['/check','/2026-Q3/analysis','/2026-Q4/approve']){
    assert.equal((await request(path,{body:{},role:null})).status,401);
    assert.equal((await request(path,{body:{}})).status,403);
    assert.equal((await request(path,{body:{},role:'admin',headers:{origin:'https://another.example'}})).status,403);
    assert.equal((await request(path,{body:{},role:'admin',headers:{'content-type':'text/plain'}})).status,400);
  }
  assert.equal(calls.init,0);
  const admin=await request('/reports',{role:'admin'}),standard=await request('/reports');
  assert.match(standard.headers.get('cache-control'),/no-store/);
  assert.equal(admin.body.admin.queue[0].hash,approvalHash);
  assert.equal(standard.body.admin,undefined);
  assert.equal(standard.body.reports.at(-1).key,'2026-Q3');
  assert.doesNotMatch(JSON.stringify(standard.body),/fake-key|team@example|2026-Q4/);
  assert.equal((await request('/2026-Q4/context')).status,404);
  assert.equal((await request('/2026-Q4/export/pdf')).status,404);
  assert.equal((await request('/2026-Q3/context')).body.analysis,null);
  assert.deepEqual(calls,{init:1,checks:[],approvals:[],analyses:[],mails:[],exports:[]});
});

test('BTHK is opt-in even if a key and recipients exist, stale review cannot publish',async t=>{
  const {calls,runner,request,post}=await fixture(t,{config:{OPENAI_API_KEY:'fake-key',BTHK_NOTIFY_TO:'team@example.test'}});
  assert.equal(runner.auto,false);
  const disabled=await post('/2026-Q3/analysis');
  assert.equal(disabled.body.code,'BTHK_AI_NOT_CONFIGURED');
  const stale=await post('/2026-Q4/approve',{hash:'b'.repeat(64)});
  assert.equal(stale.status,409);
  assert.doesNotMatch(JSON.stringify(stale.body),/private/);
  assert.equal((await request('/2026-Q4/context')).status,404);
  const published=await post('/2026-Q4/approve',{hash:approvalHash,actor:888});
  assert.deepEqual(published.body,{approved:true,analysis:'off',email:'off'});
  assert.deepEqual(calls.approvals,[{key:'2026-Q4',previous:'2026-Q3',hash:approvalHash,actor:3}]);
  assert.deepEqual(calls.mails,[]);
  assert.deepEqual(calls.analyses,[]);
  assert.equal((await request('/reports')).body.reports.at(-1).key,'2026-Q4');
});

test('daily and manual checks share a claim, one approved edition generates and notifies once',async t=>{
  const {calls,runner,request,post}=await fixture(t,{config:env,repeat:true});
  assert.equal(runner.auto,true);
  const [manual,scheduled]=await Promise.all([post('/check'),runner.check()]);
  assert.equal([manual.body,scheduled].filter(v=>v.recent).length,1);
  assert.deepEqual(calls.checks,['2026-Q3']);
  assert.equal((await request('/reports',{role:'admin'})).body.admin.latest.output.staged,1);
  assert.deepEqual(calls.mails,[]);
  assert.equal((await post('/2026-Q4/approve',{hash:approvalHash})).status,409);
  assert.equal(calls.approvals.length,0);
  const approved=await post('/2026-Q4/approve',{hash:approvalHash,ai:true,notify:true});
  assert.deepEqual(approved.body,{approved:true,analysis:'ok',email:'ok'});
  assert.deepEqual((await post('/2026-Q4/analysis')).body.analysis,analysis);
  assert.deepEqual((await request('/2026-Q4/context')).body.analysis,analysis);
  await post('/2026-Q4/approve',{hash:approvalHash,ai:true,notify:true});
  assert.deepEqual(calls.analyses,[['2026-Q4','2026-Q3',4]]);
  assert.equal(calls.mails.length,1);
  assert.deepEqual(calls.mails[0].recipientEmails,['team@example.test','review@example.test']);
  assert.match(calls.mails[0].textContent,/52,50.*53,28.*Örnek analiz/s);
  assert.doesNotMatch(calls.mails[0].textContent,/fake-key/);
});

test('optional downstream failures preserve approval, throttle analysis and prevent duplicate uncertain email',async t=>{
  const {calls,post,request}=await fixture(t,{config:env,fail:{ai:true,mail:true},repeat:true});
  const result=await post('/2026-Q4/approve',{hash:approvalHash,ai:true,notify:true});
  assert.deepEqual(result.body,{approved:true,analysis:'error',email:'unknown'});
  assert.equal((await request('/2026-Q4/context')).body.analysis,null);
  assert.equal((await post('/2026-Q4/analysis')).status,429);
  await post('/2026-Q4/approve',{hash:approvalHash,ai:true,notify:true});
  assert.equal(calls.mails.length,1);
  assert.equal(calls.analyses.length,1);
  assert.equal((await db.query("SELECT state FROM bthk_operations WHERE kind='notify'")).rows[0].state,'unknown');
});

test('BTHK export delegates approved pairs to the requested format and rejects invalid periods or formats',async t=>{
  const {calls,request}=await fixture(t);
  for(const format of ['pdf','pptx']){
    const result=await request('/2026-Q3/export/'+format);
    assert.ok(result.headers.get('content-disposition').includes('BTHK-2026-Q3.'+format));
    assert.equal(result.body.toLowerCase(),'mock-'+format);
  }
  assert.equal((await request('/2026-Q7/export/pdf')).status,404);
  assert.equal((await request('/2026-Q3/export/html')).status,404);
  assert.deepEqual(calls.exports,[['Pdf','2026-Q3','2026-Q2'],['Pptx','2026-Q3','2026-Q2']]);
});

test('BTHK falls back to the bundled archive on read failure and suppresses operational diagnostics',async t=>{
  const {request,post}=await fixture(t,{fail:{list:true,check:true}});
  const fallback=await request('/reports',{role:'admin'});
  assert.equal(fallback.body.archiveOnly,true);
  assert.equal(fallback.body.reports.at(-1).key,'2026-Q3');
  assert.equal(fallback.body.admin,undefined);
  const check=await post('/check');
  assert.equal(check.status,503);
  assert.deepEqual(check.body,{code:'BTHK_UNAVAILABLE'});
  assert.doesNotMatch(JSON.stringify(fallback.body),/redacted/);
});
