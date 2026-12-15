import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {createLocalChromeBroker} from '../src/local-chrome-broker.js';
import {CHROME_PAGES} from '../src/local-chrome-pages.js';

const token='74ab'.repeat(16);
const page=({slug,revision,url})=>({slug,revision,url});
const source=page(CHROME_PAGES[0]);

async function setup(t,options={}){
  let time=0;
  const broker=createLocalChromeBroker({token,now:()=>time,...options});
  const app=express();
  app.use(express.json({limit:'1mb'}));
  broker.register(app);
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=async(path,body={},headers={})=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/local-chrome/'+path,{
      method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},
      body:JSON.stringify(body)
    });
    assert.equal(response.headers.get('cache-control'),'no-store');
    return response;
  };
  return {request:broker.request,post,advance:ms=>{time+=ms}};
}

test('disabled and malformed keys fail closed without waiting for a helper',async t=>{
  for(const key of ['',token.toUpperCase(),token.slice(2),'x'.repeat(64)]){
    const {request,post}=await setup(t,{token:key});
    assert.equal((await post('claim')).status,404);
    assert.equal(await request(source),null);
  }
});

test('a session, bad bearer or browser origin cannot signal availability or submit evidence',async t=>{
  const {request,post}=await setup(t);
  for(const path of ['claim','result']){
    for(const authorization of ['',token,'Bearer '+token.toUpperCase(),'Bearer '+'0'.repeat(64)]){
      assert.equal((await post(path,{}, {authorization,cookie:'mp_session=test'})).status,401);
    }
    assert.equal((await post(path,{}, {origin:'https://marketspulse.cloud'})).status,403);
  }
  assert.equal(await request(source),null);
});

test('only recently polled, exact registry pages are requested and each challenge is single-use',async t=>{
  const {request,post,advance}=await setup(t);
  assert.equal((await post('claim')).status,204);
  advance(30000);
  assert.equal(await request(source),null);
  assert.equal((await post('claim')).status,204);
  for(const change of [{slug:'other'},{revision:source.revision+1},{url:source.url+'?bad'}]){
    assert.equal(await request({...source,...change}),null);
  }
  const input={...source},waiting=request(input);
  input.url='https://invalid.example';
  assert.equal(await request(source),null);
  const job=await (await post('claim')).json();
  assert.match(job.id,/^[0-9a-f]{64}$/);
  assert.deepEqual(job,{id:job.id,...source});
  assert.equal((await post('claim')).status,204);
  const evidence={cards:[{name:'Superbox'}]},result={...job,evidence};
  for(const change of [{id:'old'},{slug:'other'},{revision:String(source.revision)},{url:source.url+'?bad'}]){
    assert.equal((await post('result',{...result,...change})).status,409);
  }
  for(const value of [undefined,[],true,'bad']){
    assert.equal((await post('result',{...job,evidence:value})).status,400);
  }
  assert.equal((await post('result',{...job,evidence:{text:'ş'.repeat(65536)}})).status,413);
  assert.equal((await post('result',result)).status,204);
  assert.deepEqual(await waiting,evidence);
  const again=request(source);
  const second=await (await post('claim')).json();
  assert.notEqual(job.id,second.id);
  assert.equal((await post('result',result)).status,409);
  assert.equal((await post('result',{...second,evidence:null})).status,204);
  assert.equal(await again,null);
});

test('parallel scans cannot exchange challenges even when results arrive out of order',async t=>{
  const {request,post}=await setup(t);
  const [detail,info]=CHROME_PAGES.filter(p=>p.slug==='lifecell-digital-superbox').map(page);
  await post('claim');
  const first=request(detail),second=request(info);
  const a=await (await post('claim')).json(),b=await (await post('claim')).json();
  assert.equal((await post('result',{...b,id:a.id,evidence:{}})).status,409);
  assert.equal((await post('result',{...b,evidence:{tier:2}})).status,204);
  assert.deepEqual(await second,{tier:2});
  assert.equal((await post('result',{...a,evidence:{tier:1}})).status,204);
  assert.deepEqual(await first,{tier:1});
});

test('lost helper, late submission and unclaimed expiry never supply data',async t=>{
  const {request,post,advance}=await setup(t);
  await post('claim');
  const claimed=request(source);
  const job=await (await post('claim')).json();
  advance(90000);
  assert.equal((await post('result',{...job,evidence:{}})).status,409);
  assert.equal(await claimed,null);
  await post('claim');
  const unclaimed=request(source);
  advance(90000);
  assert.equal((await post('claim')).status,204);
  assert.equal(await unclaimed,null);
  const offline=await setup(t,{timeoutMs:10});
  await offline.post('claim');
  assert.equal(await offline.request(source),null);
  assert.equal((await offline.post('claim')).status,204);
});
