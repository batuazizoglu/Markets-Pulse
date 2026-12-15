import {test} from 'node:test';
import assert from 'node:assert/strict';
import {captureTarget,pollOnce,main} from '../scripts/local-chrome.js';
import {CHROME_PAGES} from '../src/local-chrome-pages.js';

const target=CHROME_PAGES[0];
const token='a1'.repeat(32);
const job={slug:target.slug,url:target.url,revision:target.revision,id:'16'.repeat(32)};
const evidence={variants:[{heading:'Standart Paket'}]};

function fixture({ok=true,final=target.url}={}){
  const state={closed:0,url:final};
  const frame={};
  const page={
    setViewport:async size=>{state.size=size},setCacheEnabled:async()=>{},setBypassServiceWorker:async()=>{},
    setRequestInterception:async()=>{},mainFrame:()=>frame,
    on:(event,fn)=>{if(event==='request')state.interceptor=fn},
    goto:async url=>{state.goto=url;return {ok:()=>ok,url:()=>final}},
    url:()=>state.url
  };
  const request=(url,resource='document',isMain=true)=>{
    let result;
    state.interceptor({url:()=>url,frame:()=>isMain?frame:{},resourceType:()=>resource,
      isNavigationRequest:()=>resource==='document',continue:async()=>{result=true},abort:async()=>{result=false}});
    return result;
  };
  const launch=async opts=>{
    state.options=opts;
    return {newPage:async()=>page,close:async()=>{state.closed++}};
  };
  return {state,launch,request};
}

test('local Chrome has a clean profile and only loads the exact public page and official dependencies',async()=>{
  const {launch,state,request}=fixture();
  assert.deepEqual(await captureTarget(target,{launch,read:async()=>evidence}),evidence);
  const opts=state.options;
  assert.equal(state.closed,1);
  assert.equal(state.goto,target.url);
  assert.equal(state.size.width,1440);
  assert.equal(opts.channel,'chrome');
  assert.equal(opts.pipe,true);
  assert.equal(opts.userDataDir,undefined);
  assert.ok(!opts.args?.includes('--no-sandbox'));
  assert.ok(!opts.acceptInsecureCerts);
  assert.ok(!Object.keys(opts.env).some(k=>/TOKEN|PASSWORD|SECRET|KEY|PROXY/.test(k)));
  assert.equal(request(target.url),true);
  assert.equal(request(target.url,'document',false),false);
  assert.equal(request(target.url+'?redirect'),false);
  assert.equal(request('https://cdn.lifecelldigital.com/app.js','script'),true);
  assert.equal(request('https://api.kktcell.com/','xhr'),true);
  for(const url of ['https://kktcell.com.other/','https://fakekktcell.com/','https://kktcell.com:999/',
    'https://name@kktcell.com/','http://kktcell.com/','https://www.marketspulse.cloud/','blob:','invalid']){
    assert.equal(request(url,'fetch'),false);
  }
});

test('denial, redirects, stale navigation during capture and hung reads all close Chrome',async()=>{
  for(const scenario of [{ok:false},{final:'https://other.invalid/'},{changed:true},{hung:true}]){
    const {state,launch}=fixture(scenario);
    const read=async()=>{
      if(scenario.hung)return new Promise(()=>{});
      if(scenario.changed)state.url=target.url+'?other';
      return evidence;
    };
    await assert.rejects(captureTarget(target,{launch,read,timeoutMs:100}));
    assert.equal(state.closed,1);
  }
});

test('the client cannot follow broker redirects, accept unregistered targets or send a malformed token',async()=>{
  const capture=async()=>{throw new Error('must never capture')};
  await assert.rejects(pollOnce({token:'bad',capture,fetchImpl:()=>assert.fail()}),/TOKEN/);
  for(const patch of [{id:123},{slug:'other'},{url:target.url+'?q'},{revision:target.revision+1}]){
    const fetchImpl=async(url,options)=>{
      assert.equal(options.redirect,'error');
      assert.equal(url,'https://www.marketspulse.cloud/api/local-chrome/claim');
      return Response.json({...job,...patch});
    };
    await assert.rejects(pollOnce({token,capture,fetchImpl}),/görev|kaynak/i);
  }
  await assert.rejects(pollOnce({token,capture,fetchImpl:async()=>new Response(null,{status:302})}));
  assert.equal(await pollOnce({token,capture,fetchImpl:async()=>new Response(null,{status:204})}),false);
});

test('polling posts only the bound challenge and public evidence, never local error details',async()=>{
  for(const failed of [false,true]){
    const calls=[];
    const fetchImpl=async(url,options)=>{
      assert.equal(options.method,'POST');
      assert.equal(options.headers.authorization,'Bearer '+token);
      assert.equal(options.redirect,'error');
      assert.ok(options.signal instanceof AbortSignal);
      calls.push([url,JSON.parse(options.body)]);
      return calls.length===1?Response.json({...job,extra:'discard'}):new Response(null,{status:204});
    };
    const capture=async spec=>{
      assert.equal(spec,target);
      if(failed)throw new Error(token);
      return evidence;
    };
    assert.equal(await pollOnce({token,fetchImpl,capture}),true);
    assert.deepEqual(calls,[
      ['https://www.marketspulse.cloud/api/local-chrome/claim',{}],
      ['https://www.marketspulse.cloud/api/local-chrome/result',{...job,evidence:failed?null:evidence}]
    ]);
  }
});

test('--check needs no credentials, never polls or uploads, and reports only public counts',async()=>{
  const seen=[],lines=[];
  const options={token:'',log:(...args)=>lines.push(args),poll:()=>assert.fail(),
    capture:async page=>{
      seen.push(page);
      if(page.kind==='info')return {accessible:true};
      if(page.kind==='popular')return {cards:[{},{}]};
      return evidence;
    }};
  assert.equal(await main(['--check'],options),0);
  assert.deepEqual(seen,CHROME_PAGES);
  assert.equal(lines.length,4);
  assert.equal(await main(['--check'],{...options,capture:async()=>{throw new Error(token)}}),1);
  assert.equal(await main([],options),1);
  assert.ok(!JSON.stringify(lines).includes(token));
});
