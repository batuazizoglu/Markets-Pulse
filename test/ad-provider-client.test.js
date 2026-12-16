import test from 'node:test';
import assert from 'node:assert/strict';
import {providerConfig,providerStatus,providerHttpDiagnostics,startProviderRun,startProviderCountRun,getProviderRun,findProviderRun,findProviderCountRun,getProviderItems,readProviderSourceCount,fetchProviderImage,safeProviderImageUrl} from '../src/ad-provider-client.js';
import {adLibraryUrl} from '../src/ad-library-url.js';

const env={AD_CAPTURE_PROVIDER:'apify',APIFY_TOKEN:'secret-test-token',APIFY_MAX_RUN_USD:'0.50',APIFY_DAILY_BUDGET_USD:'2'};
const source={brand:'Verified provider',page_id:'159064954156749'};
const json=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}});
const run={id:'runABC12345',status:'RUNNING',defaultDatasetId:'dataABC12345',usageTotalUsd:0};
const asset={kind:'image',urls:['https://scontent.xx.fbcdn.net/ad.jpg?oh=signed']};
const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,0]);

test('lost starts are reconciled only against a unique exact source input using bounded GET requests',async()=>{
  const createdAt='2026-10-15T21:09:30Z';
  const candidate={...run,status:'SUCCEEDED',startedAt:'2026-10-15T21:09:31Z',defaultKeyValueStoreId:'storeABC12345'};
  const input={startUrls:[{url:adLibraryUrl(source)}],onlyTotal:false,includeAboutPage:false,isDetailsPerAd:false,enrichWithEcommerceData:false};
  let calls=[];
  const fetcher=async(url,options)=>{
    calls.push(url);assert.equal(options.method,'GET');assert.equal(options.headers.Authorization,'Bearer '+env.APIFY_TOKEN);
    if(url.includes('/actors/')){
      const q=new URL(url).searchParams;assert.equal(q.get('startedAfter'),'2026-10-15T21:09:25.000Z');assert.equal(q.get('startedBefore'),'2026-10-15T21:11:30.000Z');
      return json({data:{items:[candidate],offset:0,count:1,total:1}});
    }
    assert.match(url,/\/key-value-stores\/storeABC12345\/records\/INPUT$/);return json(input);
  };
  assert.deepEqual(await findProviderRun(source,{createdAt,env,fetcher}),{...run,status:'SUCCEEDED'});assert.equal(calls.length,2);
  input.startUrls[0].url=adLibraryUrl({...source,page_id:'999999'});
  assert.equal(await findProviderRun(source,{createdAt,env,fetcher}),null);
  input.startUrls[0].url=adLibraryUrl(source).replace('country=CY','country=ALL');
  assert.equal(await findProviderRun(source,{createdAt,env,fetcher}),null);
  input.startUrls[0].url=adLibraryUrl(source);input.resultsLimit=1;
  assert.equal(await findProviderRun(source,{createdAt,env,fetcher}),null);
  delete input.resultsLimit;
  const lookup=items=>findProviderRun(source,{createdAt,env,fetcher:async url=>url.includes('/actors/')?json({data:{items,offset:0,count:items.length,total:items.length}}):json(input)});
  assert.equal(await lookup([]),null);
  await assert.rejects(lookup([candidate,{...candidate,id:'runXYZ12345'}]),{code:'PROVIDER_MATCH_CONFLICT'});
  let bounded=0;
  await assert.rejects(findProviderRun(source,{createdAt,env,fetcher:async()=>{bounded++;return json({data:{items:[candidate],offset:0,count:1,total:10}});}}),{code:'PROVIDER_MATCH_SEARCH_INCOMPLETE'});
  assert.equal(bounded,1,'a truncated search cannot establish a unique match');
  await assert.rejects(findProviderRun(source,{createdAt,env,fetcher:async()=>json({error:env.APIFY_TOKEN},403)}),e=>e.code==='PROVIDER_ACCESS_DENIED'&&!String(e).includes(env.APIFY_TOKEN));
});

test('provider requires an explicit account token and cost ceilings; status never exposes the token',()=>{
  assert.equal(providerConfig({}).mode,'browser');
  assert.equal(providerConfig({AD_CAPTURE_PROVIDER:'apify'}).code,'PROVIDER_TOKEN_MISSING');
  for (const override of [{APIFY_MAX_RUN_USD:''},{APIFY_DAILY_BUDGET_USD:'0'},{APIFY_MAX_RUN_USD:'11'},{APIFY_DAILY_BUDGET_USD:'101'},{APIFY_MAX_RUN_USD:'3'},{APIFY_MAX_RUN_USD:'Infinity'},{APIFY_MAX_RUN_USD:'0.00001'},{APIFY_MAX_RUN_USD:'0.001'},{APIFY_DAILY_BUDGET_USD:'1.001'}]) {
    assert.equal(providerConfig({...env,...override}).code,'PROVIDER_BUDGET_REQUIRED');
  }
  assert.equal(providerConfig({AD_CAPTURE_PROVIDER:'unknown'}).configured,false);
  assert.equal(providerConfig({AD_CAPTURE_PROVIDER:'unknown'}).mode,'unknown');
  assert.equal(providerConfig(env).configured,true);
  assert.equal(providerStatus(env).maxRunUsd,0.5);
  assert.equal(JSON.stringify(providerStatus(env)).includes(env.APIFY_TOKEN),false);
});

test('one async run requests every active CY creative with a hard budget and bearer token only',async()=>{
  let calls=0;
  const result=await startProviderRun(source,{env,fetcher:async(url,options)=>{
    calls++;
    const parsed=new URL(url),input=JSON.parse(options.body),adUrl=new URL(input.startUrls[0].url);
    assert.equal(parsed.origin,'https://api.apify.com');
    assert.equal(parsed.pathname,'/v2/actors/apify~facebook-ads-scraper/runs');
    assert.equal(parsed.searchParams.get('maxTotalChargeUsd'),'0.5');
    assert.equal(parsed.searchParams.get('timeout'),'900');
    assert.equal(parsed.searchParams.get('restartOnError'),'false');
    assert.equal(parsed.searchParams.has('token'),false);
    assert.equal(options.headers.Authorization,'Bearer '+env.APIFY_TOKEN);
    assert.equal(options.redirect,'manual');
    assert.equal(options.method,'POST');
    assert.equal(adUrl.searchParams.get('view_all_page_id'),source.page_id);
    assert.equal(adUrl.searchParams.get('country'),'CY');
    assert.equal(adUrl.searchParams.get('media_type'),'all');
    assert.equal(Object.hasOwn(input,'resultsLimit'),false);
    assert.equal(input.onlyTotal,false);
    assert.equal(input.enrichWithEcommerceData,false);
    return json({data:run},201);
  }});
  assert.deepEqual(result,run);assert.equal(calls,1);
});

test('Telsim detail recovery and its count share one active, descending-impressions CY page query',async()=>{
  const normal={brand:'Telsim',page_id:'164143610515'};
  const retry={...normal,ad_library_sort:'total_impressions',recheck_min_ads:10};
  const inputs=[];
  const fetcher=async(url,options)=>{inputs.push(JSON.parse(options.body));return json({data:run})};
  await startProviderRun(retry,{env,fetcher});
  await startProviderCountRun(retry,{env,fetcher,maxUsd:0.02});
  assert.deepEqual(inputs.map(i=>i.onlyTotal),[false,true]);
  assert.deepEqual(inputs[0].startUrls,inputs[1].startUrls);
  const url=inputs[0].startUrls[0].url;
  assert.deepEqual(Object.fromEntries(new URL(url).searchParams),{
    active_status:'active',ad_type:'all',country:'CY',is_targeted_country:'false',media_type:'all',
    search_type:'page','sort_data[direction]':'desc','sort_data[mode]':'total_impressions',view_all_page_id:normal.page_id
  });
  const count=inputUrl=>readProviderSourceCount(retry,{...run,status:'SUCCEEDED'},{env,maxUsd:0.02,
    fetcher:async()=>json([{inputUrl,totalCount:10}],200,{'x-apify-pagination-total':'1','x-apify-pagination-count':'1','x-apify-pagination-offset':'0'})});
  assert.equal(await count(decodeURIComponent(url)),10);
  for(const other of [adLibraryUrl(normal),url.replace('country=CY','country=ALL'),url.replace('desc','asc'),url.replace(normal.page_id,'999999')])
    assert.equal(await count(other),null);
});

test('count-only starts return a durable run immediately, within the reserved cap and without waiting for completion',async()=>{
  let starts=0;
  const result=await startProviderCountRun(source,{env,maxUsd:0.02,fetcher:async(target,options)=>{
    starts++;
    const url=new URL(target),input=JSON.parse(options.body);
    assert.equal(options.method,'POST');
    assert.equal(url.searchParams.get('waitForFinish'),'0');
    assert.equal(url.searchParams.get('timeout'),'60');
    assert.equal(url.searchParams.get('maxTotalChargeUsd'),'0.02');
    assert.equal(url.searchParams.get('restartOnError'),'false');
    assert.deepEqual(input,{startUrls:[{url:adLibraryUrl(source)}],onlyTotal:true,includeAboutPage:false,isDetailsPerAd:false,enrichWithEcommerceData:false});
    return json({data:run});
  }});
  assert.deepEqual(result,run);assert.equal(starts,1);
  await assert.rejects(startProviderCountRun(source,{env,maxUsd:0.6,fetcher:async()=>assert.fail('invalid cap must not start a run')}),{code:'PROVIDER_BUDGET_REQUIRED'});
});

test('independent count reads exactly one summary from a successful count-only run for the same page and filters',async()=>{
  const url=adLibraryUrl(source),header={'x-apify-pagination-total':'1','x-apify-pagination-count':'1','x-apify-pagination-offset':'0'};
  async function count(row,status='SUCCEEDED',usageTotalUsd=0){
    let requests=0;
    const result=await readProviderSourceCount(source,{...run,status,usageTotalUsd},{env,maxUsd:0.02,fetcher:async(target,options)=>{
      requests++;
      assert.equal(options.method,'GET','reading a saved count must never start another paid run');
      assert.match(target,/\/datasets\/[^/]+\/items\?/);
      return json([row],200,header);
    }});
    assert.equal(requests,status==='SUCCEEDED'&&Number.isFinite(usageTotalUsd)&&usageTotalUsd>=0&&usageTotalUsd<0.02?1:0);
    return result;
  }
  assert.equal(await count({inputUrl:url,totalCount:4}),4);
  assert.equal(await count({inputUrl:url,totalCount:0}),0);
  assert.equal(await count({url,totalCount:0}),0);
  assert.equal(await count({url,inputUrl:url.replace('CY','ALL'),totalCount:0}),null);
  assert.equal(await count({url,error:'no_items',errorDescription:'Empty or private data for provided input',totalCount:0}),null);
  assert.equal(await count({totalCount:0}),null);
  assert.equal(await count({inputUrl:url.replace('country=CY','country=ALL'),totalCount:0}),null);
  assert.equal(await count({inputUrl:url,totalCount:0,totalCountIsMinimum:true}),null);
  assert.equal(await count({pageId:source.page_id,totalAds:4}),4);
  assert.equal(await count({pageId:source.page_id,expected_ads:4,coverage_complete:true}),4);
  assert.equal(await count({pageId:source.page_id,expected_ads:4,coverage_complete:false}),null);
  for(const row of [{inputUrl:url.replace('country=CY','country=ALL'),totalCount:4},{inputUrl:'bad',totalCount:4},{totalCount:'4'},{totalCount:4,adCount:3},{totalCount:4,totalCountIsMinimum:true},{totalCount:4,totalCountIsMinimum:'false'},{pageId:'999999',totalCount:4},{adArchiveID:'123456',totalCount:4},{totalCount:4,isResultComplete:false},{error:'blocked',totalCount:0}])assert.equal(await count(row),null);
  for(const state of ['RUNNING','TIMED-OUT','FAILED','ABORTED'])assert.equal(await count({totalCount:4},state),null);
  for(const usage of [0.02,0.03,null,NaN,-0.01])assert.equal(await count({totalCount:4},'SUCCEEDED',usage),null);
  assert.equal(await count({totalCount:4},'SUCCEEDED',0.01),4);
});

test('saved count datasets reject extra summaries and can be retried read-only after a failed read',async()=>{
  const finished={...run,status:'SUCCEEDED'},options={env,maxUsd:0.02};
  assert.equal(await readProviderSourceCount(source,finished,{...options,fetcher:async()=>json([{totalCount:1},{totalCount:1}],200,{
    'x-apify-pagination-total':'2','x-apify-pagination-count':'2','x-apify-pagination-offset':'0'
  })}),null);
  const counts={starts:0,reads:0};
  const fetcher=async(_,request)=>{
    if(request.method==='POST')counts.starts++;
    counts.reads++;
    if(counts.reads===1)return json({},503);
    return json([{totalCount:3}],200,{'x-apify-pagination-total':'1','x-apify-pagination-count':'1','x-apify-pagination-offset':'0'});
  };
  await assert.rejects(readProviderSourceCount(source,finished,{...options,fetcher}),{code:'PROVIDER_UNAVAILABLE'});
  assert.equal(await readProviderSourceCount(source,finished,{...options,fetcher}),3);
  assert.deepEqual(counts,{starts:0,reads:2});
});

test('count-start reconciliation cannot adopt a creative run or a limited input',async()=>{
  const createdAt='2026-11-21T07:00:00Z';
  const candidate={...run,status:'SUCCEEDED',startedAt:'2026-11-21T07:00:01Z',defaultKeyValueStoreId:'storeABC12345'};
  const input={startUrls:[{url:adLibraryUrl(source)}],onlyTotal:true,includeAboutPage:false,isDetailsPerAd:false,enrichWithEcommerceData:false};
  const fetcher=async(url,options)=>{
    assert.equal(options.method,'GET');
    return url.includes('/actors/')?json({data:{items:[candidate],offset:0,count:1,total:1}}):json(input);
  };
  assert.deepEqual(await findProviderCountRun(source,{createdAt,env,fetcher}),{...run,status:'SUCCEEDED'});
  assert.equal(await findProviderRun(source,{createdAt,env,fetcher}),null);
  input.onlyTotal=false;assert.equal(await findProviderCountRun(source,{createdAt,env,fetcher}),null);
  input.onlyTotal=true;input.maxItems=1;assert.equal(await findProviderCountRun(source,{createdAt,env,fetcher}),null);
});

test('ambiguous create failure is marked and never retried; provider error text is redacted',async()=>{
  let calls=0;
  await assert.rejects(startProviderRun(source,{env,fetcher:async()=>{calls++;throw new Error('connection '+env.APIFY_TOKEN);}}),error=>{
    assert.equal(error.ambiguous,true);assert.equal(error.code,'PROVIDER_CONNECTION_FAILED');
    assert.equal(String(error).includes(env.APIFY_TOKEN),false);return true;
  });
  assert.equal(calls,1);
  for (const response of [json({error:'server '+env.APIFY_TOKEN},503),json({},408),new Response(null,{status:302}),new Response('<html>'+env.APIFY_TOKEN+'</html>'),json({data:{id:'invalid'}})]) {
    await assert.rejects(startProviderRun(source,{env,fetcher:async()=>response}),error=>error.ambiguous===true && !String(error).includes(env.APIFY_TOKEN));
  }
});

test('authentication and rate restrictions do not become ambiguous retries; long Retry-After is preserved',async()=>{
  await assert.rejects(startProviderRun(source,{env,fetcher:async()=>json({error:env.APIFY_TOKEN},403)}),error=>error.code==='PROVIDER_ACCESS_DENIED' && !error.ambiguous && !String(error).includes(env.APIFY_TOKEN));
  await assert.rejects(startProviderRun(source,{env,fetcher:async()=>json({},429,{'retry-after':'172800'})}),error=>error.code==='PROVIDER_RATE_LIMITED' && error.retry_after_ms===172800000 && !error.ambiguous);
});

test('HTTP diagnostics distinguish safe status classes without reading or retaining provider response data',async()=>{
  const cases=[
    [401,'AUTH_FAILED','authentication',false],[402,'PAYMENT_REQUIRED','payment',false],
    [403,'ACCESS_DENIED','access_denied',false],[451,'ACCESS_DENIED','access_denied',false],
    [400,'REQUEST_INVALID','validation',false],[422,'REQUEST_INVALID','validation',false],
    [404,'NOT_FOUND','not_found',false],[429,'RATE_LIMITED','rate_limit',false],
    [408,'UNAVAILABLE','unavailable',true],[503,'UNAVAILABLE','unavailable',true],[302,'HTTP_ERROR','http_error',true]
  ];
  for(const [status,suffix,category,ambiguous] of cases) {
    let calls=0,cancels=0;
    const response={ok:false,status,headers:new Headers({'retry-after':'120','x-private-info':env.APIFY_TOKEN}),body:{
      cancel:async()=>{cancels++;},getReader:()=>assert.fail('error bodies must never be consumed')
    },text:()=>assert.fail('error bodies must never be consumed'),json:()=>assert.fail('error bodies must never be consumed')};
    await assert.rejects(startProviderRun(source,{env,fetcher:async()=>{calls++;return response;}}),error=>{
      assert.equal(error.code,'PROVIDER_'+suffix);assert.equal(error.http_status,status);assert.equal(error.error_category,category);
      assert.equal(error.ambiguous===true,ambiguous);assert.equal(JSON.stringify(error).includes(env.APIFY_TOKEN),false);
      assert.equal(Object.hasOwn(error,'headers'),false);assert.equal(Object.hasOwn(error,'body'),false);return true;
    });
    assert.equal(calls,1);assert.equal(cancels,1);
  }
});

test('diagnostics accept numeric HTTP statuses only and known-code exceptions are rebuilt without secret properties',async()=>{
  for(const status of ['402',0,600,NaN,Infinity,402.5,env.APIFY_TOKEN])assert.deepEqual(providerHttpDiagnostics({http_status:status,error_category:env.APIFY_TOKEN}),{});
  assert.deepEqual(providerHttpDiagnostics({http_status:402,error_category:env.APIFY_TOKEN}),{http_status:402,error_category:'payment'});
  await assert.rejects(getProviderRun(run.id,{env,fetcher:async()=>{throw Object.assign(new Error(env.APIFY_TOKEN),{
    code:'PROVIDER_HTTP_ERROR',http_status:404,body:env.APIFY_TOKEN,url:'https://example.test/?token='+env.APIFY_TOKEN
  });}}),error=>{
    assert.equal(error.message,'PROVIDER_HTTP_ERROR');assert.equal(error.http_status,404);assert.equal(error.error_category,'not_found');
    assert.equal(JSON.stringify(error).includes(env.APIFY_TOKEN),false);return true;
  });
});

test('run lookup validates identity and accepts running jobs without treating them as empty',async()=>{
  assert.equal((await getProviderRun(run.id,{env,fetcher:async()=>json({data:run})})).status,'RUNNING');
  await assert.rejects(getProviderRun('../users/me',{env,fetcher:()=>assert.fail('invalid ID must not fetch')}),{code:'PROVIDER_ID_INVALID'});
  await assert.rejects(getProviderRun(run.id,{env,fetcher:async()=>json({data:{...run,id:'wrongABC1234'}})}),{code:'PROVIDER_RESPONSE_INVALID'});
});

test('dataset pagination reads raw arrays beyond twelve ads and checks transport counts',async()=>{
  const all=Array.from({length:27},(_,i)=>({adArchiveId:String(100000+i)}));
  const fetcher=async(url)=>{
    const query=new URL(url).searchParams,offset=Number(query.get('offset')),limit=Number(query.get('limit')),items=all.slice(offset,offset+limit);
    assert.equal(query.get('clean'),'false');
    return json(items,200,{'x-apify-pagination-total':'27','x-apify-pagination-offset':String(offset),'x-apify-pagination-count':String(items.length)});
  };
  const first=await getProviderItems('dataset12345',{env,offset:0,limit:20,fetcher});
  const second=await getProviderItems('dataset12345',{env,offset:first.count,limit:20,fetcher});
  assert.equal(first.total,27);assert.deepEqual([...first.items,...second.items],all);
  await assert.rejects(getProviderItems('dataset12345',{env,fetcher:async()=>json([])}),{code:'PROVIDER_RESPONSE_INVALID'});
  await assert.rejects(getProviderItems('dataset12345',{env,fetcher:async()=>json([] ,200,{'x-apify-pagination-total':'2','x-apify-pagination-offset':'0','x-apify-pagination-count':'0'})}),{code:'PROVIDER_RESPONSE_INVALID'});
});

test('media URL validation excludes private hosts, lookalikes, credentials and unsafe protocols',()=>{
  assert.equal(safeProviderImageUrl('https://scontent.xx.fbcdn.net/a.jpg'), 'https://scontent.xx.fbcdn.net/a.jpg');
  assert.equal(safeProviderImageUrl('https://platform-lookaside.fbsbx.com/a.jpg#fragment'),'https://platform-lookaside.fbsbx.com/a.jpg');
  for (const raw of ['http://scontent.xx.fbcdn.net/a.jpg','https://fbcdn.net.evil.test/a.jpg','https://127.0.0.1/a.jpg','https://169.254.169.254/','https://user:pass@fbcdn.net/a','https://fbcdn.net:8080/a','file:///etc/passwd','data:image/png;base64,AAA']) assert.equal(safeProviderImageUrl(raw),null,raw);
});

test('media downloads original bytes without API credentials and follows only validated HTTPS Meta redirects',async()=>{
  const requests=[];
  const result=await fetchProviderImage(asset,{fetcher:async(url,options)=>{
    requests.push(url);assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');
    assert.equal(Object.hasOwn(options.headers,'Authorization'),false);assert.equal(Object.hasOwn(options.headers,'Cookie'),false);
    return requests.length===1 ? new Response(null,{status:302,headers:{location:'https://scontent.yy.fbcdn.net/creative.jpg'}}) : new Response(jpeg,{headers:{'content-type':'image/jpeg'}});
  }});
  assert.deepEqual(result.bytes,jpeg);assert.equal(result.mime,'image/jpeg');assert.equal(requests.length,2);
  let calls=0;
  await assert.rejects(fetchProviderImage(asset,{fetcher:async()=>{calls++;return new Response(null,{status:302,headers:{location:'http://169.254.169.254/latest/meta-data'}});}}),{code:'MEDIA_URL_INVALID'});
  assert.equal(calls,1);
});

test('media redirects are bounded and access/rate denials stop before trying another alternative',async()=>{
  let calls=0;
  await assert.rejects(fetchProviderImage(asset,{fetcher:async()=>{calls++;return new Response(null,{status:302,headers:{location:'/again.jpg'}});}}),{code:'MEDIA_REDIRECT_LIMIT'});
  assert.equal(calls,4);
  for (const status of [403,429,451]) {
    calls=0;
    await assert.rejects(fetchProviderImage({...asset,urls:[...asset.urls,'https://scontent.xx.fbcdn.net/alt.jpg']},{fetcher:async()=>{calls++;return new Response(null,{status,headers:{'retry-after':'120'}});}}),error=>error.code===(status===403 ? 'MEDIA_AUTH_FAILED' : status===451?'MEDIA_ACCESS_DENIED':'MEDIA_RATE_LIMITED') && error.http_status===status);
    assert.equal(calls,1);
  }
});

test('media is bounded by streamed size and actual image signature; an unavailable resolution can fall back',async()=>{
  await assert.rejects(fetchProviderImage(asset,{fetcher:async()=>new Response('<html>not an image</html>',{headers:{'content-type':'image/jpeg'}})}),{code:'MEDIA_TYPE_INVALID'});
  await assert.rejects(fetchProviderImage(asset,{fetcher:async()=>new Response(jpeg,{headers:{'content-type':'image/jpeg','content-length':String(8*1024*1024+1)}})}),{code:'MEDIA_TOO_LARGE'});
  await assert.rejects(fetchProviderImage(asset,{fetcher:async()=>new Response(Buffer.alloc(8*1024*1024+1),{headers:{'content-type':'image/jpeg'}})}),{code:'MEDIA_TOO_LARGE'});
  let calls=0;
  const result=await fetchProviderImage({...asset,urls:[...asset.urls,'https://scontent.xx.fbcdn.net/smaller.jpg']},{fetcher:async()=>{calls++;return calls===1 ? new Response(null,{status:404}) : new Response(jpeg,{headers:{'content-type':'image/jpeg'}});}});
  assert.deepEqual(result.bytes,jpeg);assert.equal(calls,2);
});

test('media service-unavailable honors Retry-After before another resolution or retry',async()=>{
  let requests=0;
  await assert.rejects(fetchProviderImage({...asset,urls:[...asset.urls,...asset.urls]},{fetcher:async()=>{
    requests++;return new Response('untrusted body',{status:503,headers:{'retry-after':'180'}});
  }}),e=>e.code==='MEDIA_DOWNLOAD_FAILED'&&e.http_status===503&&e.retry_after_ms===180000&&!e.message.includes('untrusted'));
  assert.equal(requests,1);
});
