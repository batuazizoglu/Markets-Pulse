import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogEvidence,createCloudReader} from '../src/catalog-cloud.js';
import {createMobileCatalog,KKTCELL_SOURCES as mobile} from '../src/kktcell-benchmark.js';
import {detailPage,popularPage} from '../src/local-chrome-pages.js';
import {startCatalogRun} from '../src/ad-provider-client.js';

const env={AD_CAPTURE_PROVIDER:'apify',APIFY_TOKEN:'fake-test-key',APIFY_DAILY_BUDGET_USD:'1',APIFY_MAX_RUN_USD:'0.3'};
const timeout=()=>{throw Object.assign(new Error('fetch failed'),{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}})};
const html=source=>'<a href="/paketler/'+source.slug.slice(8)+'/turbo">Turbo 10 '+(source.type==='prepaid'?'Faturasız':'Faturalı')+' 10 GB INTERNET 999 TL/AY</a>';
const now=Date.now();
const observed_at=new Date(now).toISOString();
const items=[...mobile.map(s=>({url:s.url,html:html(s),observed_at})),{url:popularPage.url,html:'<a>price</a>',observed_at},
  {url:detailPage.url,variants:[{},{},{},{}],observed_at}];
function setup({credit=2,spent=0,ambiguous=false,retryHour,status='SUCCEEDED',dataset=items}={}){
  const starts=[],logs=[],reservations=[];
  let reserved=0,data={};
  const store={read:async slug=>data[slug],reserve:async args=>{reservations.push(args);return ++reserved===1?'1':null},
    save:async (id,pages)=>{data=pages;return true}};
  async function fetcher(url,options){
    const u=new URL(url);
    assert.equal(u.origin,'https://api.apify.com');
    assert.equal(options.headers.Authorization,'Bearer '+env.APIFY_TOKEN);
    if(u.pathname==='/v2/users/me')return Response.json({data:{plan:{monthlyUsageCreditsUsd:credit}}});
    if(u.pathname==='/v2/users/me/limits')return Response.json({data:{current:{monthlyUsageUsd:spent},limits:{maxMonthlyUsageUsd:10}}});
    if(options.method==='POST'){
      starts.push({url,body:options.body});
      if(ambiguous)throw Error(env.APIFY_TOKEN);
      return Response.json({data:{id:'BatchId',status:'RUNNING'}});
    }
    if(u.pathname==='/v2/actor-runs/BatchId')return Response.json({data:{id:'BatchId',status,usageTotalUsd:0.007,defaultDatasetId:'OutputDataset'}});
    if(u.pathname==='/v2/logs/BatchId')return new Response('Navigation timeout '+env.APIFY_TOKEN+' other private text');
    assert.equal(u.pathname,'/v2/datasets/OutputDataset/items');
    return Response.json(dataset,{headers:{'x-apify-pagination-total':String(dataset.length),'x-apify-pagination-offset':'0','x-apify-pagination-count':String(dataset.length)}});
  }
  return {starts,logs,reservations,read:createCloudReader({store,mobile,env:{...env,MP_CATALOG_RETRY_HOUR:retryHour},fetcher,wait:async()=>{},now:()=>now,log:(...l)=>logs.push(l)})};
}

test('operator retry is time-bound, incomplete pages remain unhealthy and provider logs stay private',async()=>{
  const retryHour=observed_at.slice(0,13);
  const {read,reservations,logs,starts}=setup({retryHour,status:'TIMED-OUT',dataset:[items[0],{...items[1],'#error':true}]});
  assert.equal((await read(mobile[0])).html,items[0].html);
  assert.equal(await read(mobile[1]),null);
  assert.deepEqual(reservations[0],{retryHour});
  assert.equal(starts.length,1);
  assert.match(JSON.stringify(logs),/timeout/);
  assert.doesNotMatch(JSON.stringify(logs),/private|fake-test-key/);
  const next=setup({retryHour:'2000-01-01T01'});
  await next.read(mobile[0]);
  assert.deepEqual(next.reservations,[undefined]);
});

test('overlapping startup, mobile and FWA calls share one capped run and reuse its results',async t=>{
  const {read,starts,logs}=setup();
  const calls=t.mock.method(globalThis,'fetch',timeout);
  const catalog=createMobileCatalog({backup:read});
  const [a,b]=await Promise.all([catalog(),catalog(true)]);
  assert.equal(a,b);
  assert.equal(calls.mock.callCount(),8);
  assert.equal(a.rows.length,4);
  assert.ok(a.sources.every(x=>x.ok&&x.transport==='apify'&&x.observed_at===observed_at));
  assert.equal((await read(detailPage)).variants.length,4);
  assert.equal((await read(popularPage)).html,items[4].html);
  assert.equal(starts.length,1);
  assert.equal(new URL(starts[0].url).searchParams.get('maxTotalChargeUsd'),'0.02');
  assert.equal(JSON.stringify({logs,starts}).includes(env.APIFY_TOKEN),false);
  assert.equal(await read({...popularPage,url:'https://example.com/'}),null);
});

test('no credit, over-budget call and uncertain POST never spend extra', async()=>{
  for(const args of [{credit:0},{spent:1.99},{ambiguous:true}]){
    const {read,starts,logs}=setup(args);
    assert.equal(await read(mobile[0]),null);
    assert.equal(await read(mobile[1]),null);
    assert.equal(starts.length,args.ambiguous?1:0);
    assert.ok(!JSON.stringify(logs).includes(env.APIFY_TOKEN));
  }
  await assert.rejects(startCatalogRun({},{env,ceiling:0.03}),/BUDGET/);
});

test('wrong targets, old, partial, duplicated or unsafe cloud evidence cannot be used',()=>{
  const [x]=items;
  for(const bad of [[x,x],[{...x,url:'http://www.kktcell.com/faturasiz'}],
    [{...x,observed_at:new Date(now-3600001).toISOString()}],[{...x,html:'<script>bad</script>'}],
    [{...x,'#error':true}],[{...items[5],variants:[{}]}]]){
    assert.deepEqual(catalogEvidence(bad,[...mobile,detailPage],now,now),{});
  }
});

test('HTTP denials, invalid redirects, empty responses and invalid certificates do not trigger recovery',async t=>{
  let backups=0;
  const read=createMobileCatalog({backup:async()=>{backups++}});
  const direct=t.mock.method(globalThis,'fetch',()=>new Response('no',{status:403}));
  for(const response of [()=>new Response('no',{status:429}),()=>new Response('<body></body>'),
    ()=>new Response(null,{status:302,headers:{Location:'https://bad.example/'}}),
    ()=>{throw Object.assign(new Error('TLS'),{code:'CERT_HAS_EXPIRED'})}]){
    assert.ok((await read(true)).sources.every(x=>!x.ok));
    direct.mock.mockImplementation(response);
  }
  assert.ok((await read(true)).sources.every(x=>!x.ok));
  assert.equal(backups,0);
});

test('approved alternate host serves official cards and preserves canonical source URL',async t=>{
  t.mock.method(globalThis,'fetch',url=>{
    if(url.includes('www.'))return timeout();
    return new Response(html(mobile.find(s=>s.url.replace('www.','')===url)));
  });
  const result=await createMobileCatalog()();
  assert.ok(result.sources.every(s=>s.ok&&s.transport==='alternate'));
  assert.deepEqual(result.rows.map(row=>row.source_url),mobile.map(s=>s.url));
});

test('after restart reads the same run without new credit, reservation or POST, and waits out dataset lag',async()=>{
  const delays=[],logs=[];
  let poll=0,reads=0,saved;
  const store={read:async()=>null,current:async()=>({runId:'KnownRun',startedAt:observed_at,id:'98'}),
    save:async(id,pages)=>{assert.equal(id,'98');saved=pages;return true}};
  const fetcher=async(url,{method})=>{
    assert.equal(method,'GET');
    if(url.endsWith('/actor-runs/KnownRun')){
      if(!poll++)return new Response('bad upstream '+env.APIFY_TOKEN);
      return Response.json({data:{id:'KnownRun',status:'SUCCEEDED',usageTotalUsd:0.012,defaultDatasetId:'OutputDataset'}});
    }
    assert.ok(url.includes('/datasets/OutputDataset/items?'));
    assert.equal(new URL(url).searchParams.get('clean'),'false');
    return Response.json(items,{headers:{'x-apify-pagination-total':String(++reads<3?0:6),
      'x-apify-pagination-count':'6','x-apify-pagination-offset':'0'}});
  };
  const read=createCloudReader({store,mobile,env,fetcher,wait:async ms=>delays.push(ms),now:()=>now,log:(...l)=>logs.push(l)});
  const results=await Promise.all(mobile.map(read));
  assert.equal(results.filter(Boolean).length,4);
  assert.equal(Object.keys(saved).length,6);
  assert.deepEqual(delays,[1250,1250,4500]);
  assert.match(JSON.stringify(logs),/pagination_total/);
  assert.doesNotMatch(JSON.stringify(logs),/fake-test-key|KnownRun|OutputDataset|upstream/);
});

test('missing pagination requires independently verified dataset identity and cardinality',async()=>{
  const {getCatalogItems}=await import('../src/ad-provider-client.js');
  const get=(data,rows=items)=>getCatalogItems('OutputDataset',{env,expected:6,fetcher:async url=>
    Response.json(url.endsWith('/OutputDataset')?{data}:rows)});
  assert.deepEqual(await get({id:'OutputDataset',itemCount:6}),items);
  for(const data of [{id:'OtherDataset',itemCount:6},{id:'OutputDataset',itemCount:5},{}])
    await assert.rejects(get(data),/RESPONSE_INVALID/);
  await assert.rejects(get({id:'OutputDataset',itemCount:7},[...items,items[0]]),/RESPONSE_INVALID/);
});

test('a known run is attached before polling and denial is not retried',async()=>{
  const order=[];
  const store={read:async()=>null,reserve:async()=>{order.push('reserve');return '1'},
    attach:async(id,run)=>{order.push([id,run]);return true}};
  const fetcher=async(url,{method})=>{
    if(url.endsWith('/me'))return Response.json({data:{plan:{monthlyUsageCreditsUsd:2}}});
    if(url.endsWith('/limits'))return Response.json({data:{current:{monthlyUsageUsd:1},limits:{maxMonthlyUsageUsd:3}}});
    order.push(method);
    if(method==='POST')return Response.json({data:{id:'KnownRun',status:'RUNNING'}});
    return new Response('denied',{status:403});
  };
  const read=createCloudReader({store,mobile,env,fetcher,wait:async()=>{},now:()=>now,log:()=>{}});
  assert.equal(await read(mobile[0]),null);
  assert.deepEqual(order,['reserve','POST',['1','KnownRun'],'GET']);
});

test('uncertain create reconciles only unique in-window runs with the exact input and no new starts',async()=>{
  const {catalogActorInput}=await import('../src/official-catalog-actor.js');
  const {findCatalogRun}=await import('../src/ad-provider-client.js');
  const body=catalogActorInput(items.map(x=>x.url));
  const run={id:'KnownRun',status:'RUNNING',startedAt:observed_at,defaultKeyValueStoreId:'KeyValueStore'};
  const find=(input,runs=[run])=>findCatalogRun(body,now,{env,fetcher:async(url,{method})=>{
    assert.equal(method,'GET');
    return Response.json(url.endsWith('/records/INPUT')?input:{data:{items:runs,total:runs.length,count:runs.length,offset:0}});
  }});
  assert.equal(await find(body),'KnownRun');
  assert.equal(await find({...body,pageFunction:'changed'}),null);
  assert.equal(await find(body,[run,run]),null);
  assert.equal(await find(body,[{...run,startedAt:new Date(now-30000).toISOString()}]),null);
});
