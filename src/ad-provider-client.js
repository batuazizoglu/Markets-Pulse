import {adLibraryUrl,sameAdLibraryQuery} from './ad-library-url.js';

const API = 'https://api.apify.com/v2';
const RUN_ID = /^[A-Za-z0-9]{5,64}$/;
const PAGE_ID = /^\d{5,30}$/;
const RUN_STATES = new Set(['READY','RUNNING','SUCCEEDED','FAILED','TIMING-OUT','TIMED-OUT','ABORTING','ABORTED']);
const HTTP_CODES = {
  authentication:'AUTH_FAILED',access_denied:'ACCESS_DENIED',payment:'PAYMENT_REQUIRED',
  validation:'REQUEST_INVALID',not_found:'NOT_FOUND',rate_limit:'RATE_LIMITED',unavailable:'UNAVAILABLE',http_error:'HTTP_ERROR'
};

function failure(code, details = {}) {
  return Object.assign(new Error(code), {code, ...details});
}
function budget(raw, maximum) {
  if (typeof raw !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0.01 && value <= maximum ? value : null;
}
export function providerConfig(env = process.env) {
  const requested = String(env.AD_CAPTURE_PROVIDER || 'browser').trim().toLowerCase();
  const base = {mode:requested,configured:false,code:null,maxRunUsd:0,dailyBudgetUsd:0};
  if (!['browser','apify'].includes(requested)) return {...base,code:'PROVIDER_CONFIG_INVALID'};
  if (requested === 'browser') return {...base,configured:true};
  const token = String(env.APIFY_TOKEN || '').trim();
  if (!token || /[\r\n]/.test(token)) return {...base,code:'PROVIDER_TOKEN_MISSING'};
  const maxRunUsd = budget(env.APIFY_MAX_RUN_USD,10), dailyBudgetUsd = budget(env.APIFY_DAILY_BUDGET_USD,100);
  if (maxRunUsd === null || dailyBudgetUsd === null || maxRunUsd > dailyBudgetUsd) return {...base,code:'PROVIDER_BUDGET_REQUIRED'};
  return {...base,configured:true,token,maxRunUsd,dailyBudgetUsd};
}
export function providerStatus(env = process.env) {
  const {token, ...status} = providerConfig(env);
  return status;
}
function configured(env) {
  const config = providerConfig(env);
  if (!config.configured || config.mode !== 'apify') throw failure(config.code || 'PROVIDER_NOT_SELECTED');
  return config;
}
function retryDelay(value) {
  const raw = String(value || '').trim();
  const delay = /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw)*1000 : Date.parse(raw)-Date.now();
  return Number.isFinite(delay) && delay > 0 ? delay : 60000;
}
// Diagnostics are derived only from a numeric status, never a provider body, URL or header.
export function providerHttpDiagnostics(error) {
  const status=error?.http_status;
  if(!Number.isInteger(status) || status<100 || status>599)return {};
  const category=[401,407].includes(status)?'authentication':status===402?'payment':[403,451].includes(status)?'access_denied':
    status===404?'not_found':status===429?'rate_limit':status===408 || status>=500?'unavailable':
    [400,405,406,409,410,411,412,413,414,415,416,417,421,422,423,424,425,426,428,431].includes(status)?'validation':'http_error';
  return {http_status:status,error_category:category};
}
function httpFailure(status, headers, prefix, ambiguous = false) {
  const diagnostics=providerHttpDiagnostics({http_status:status});
  const code=prefix==='PROVIDER' ? prefix+'_'+(HTTP_CODES[diagnostics.error_category] || 'HTTP_ERROR') :
    [401,403,407].includes(status)?prefix+'_AUTH_FAILED':status===451?prefix+'_ACCESS_DENIED':status===429?prefix+'_RATE_LIMITED':prefix+'_HTTP_ERROR';
  return failure(code,{...diagnostics,...(status===429||(prefix==='MEDIA'&&status===503&&headers?.get?.('retry-after')) ? {retry_after_ms:retryDelay(headers?.get?.('retry-after'))} : {}),...(ambiguous ? {ambiguous:true} : {})});
}
async function limitedBody(response, maximum, signal) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maximum) {
    await response.body?.cancel?.().catch(()=>{});
    throw failure('RESPONSE_TOO_LARGE');
  }
  if (!response.body?.getReader) throw failure('RESPONSE_BODY_INVALID');
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  const cancel = () => {reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    for (;;) {
      if (signal.aborted) throw failure('REQUEST_TIMEOUT');
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {await reader.cancel().catch(()=>{});throw failure('RESPONSE_TOO_LARGE');}
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks,size);
  } finally {signal.removeEventListener('abort',cancel);reader.releaseLock();}
}
async function deadline(operation, ms = 20000) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve,reject)=>{timer=setTimeout(()=>{controller.abort();reject(failure('REQUEST_TIMEOUT'));},ms);});
  try {return await Promise.race([operation(controller.signal),timeout]);}
  finally {clearTimeout(timer);controller.abort();}
}
async function apiRequest(path, {env,fetcher=fetch,method='GET',body,maxBytes=8*1024*1024,asText=false} = {}) {
  const config = configured(env);
  try {
    return await deadline(async signal => {
      const response = await fetcher(API+path,{method,redirect:'manual',signal,headers:{Authorization:'Bearer '+config.token,...(body ? {'Content-Type':'application/json'} : {})},...(body ? {body:JSON.stringify(body)} : {})});
      if (!response.ok) {
        await response.body?.cancel?.().catch(()=>{});
        throw httpFailure(response.status,response.headers,'PROVIDER',method==='POST' && (response.status>=500 || response.status===408 || (response.status>=300 && response.status<400)));
      }
      const bytes = await limitedBody(response,maxBytes,signal);
      if(asText)return {value:bytes.toString('utf8')};
      let value;
      try {value=JSON.parse(bytes.toString('utf8'));} catch {throw failure('PROVIDER_RESPONSE_INVALID');}
      return {value,headers:response.headers};
    });
  } catch (error) {
    const known = Object.values(HTTP_CODES).some(code=>error?.code==='PROVIDER_'+code);
    if (known) throw failure(error.code,{...providerHttpDiagnostics(error),...(error?.ambiguous===true?{ambiguous:true}:{}),
      ...(error.code==='PROVIDER_RATE_LIMITED'?{retry_after_ms:Number.isFinite(error.retry_after_ms) && error.retry_after_ms>0?error.retry_after_ms:60000}:{})});
    const code = error?.code === 'REQUEST_TIMEOUT' ? 'PROVIDER_TIMEOUT' : error?.code === 'RESPONSE_TOO_LARGE' ? 'PROVIDER_RESPONSE_TOO_LARGE' : error?.code === 'PROVIDER_RESPONSE_INVALID' || error?.code === 'RESPONSE_BODY_INVALID' ? 'PROVIDER_RESPONSE_INVALID' : 'PROVIDER_CONNECTION_FAILED';
    throw failure(code,method==='POST' ? {ambiguous:true} : {});
  }
}
function safeRun(value, ambiguous = false) {
  const data = value?.data;
  if (!data || !RUN_ID.test(data.id || '') || !RUN_STATES.has(data.status) || (data.defaultDatasetId != null && !RUN_ID.test(data.defaultDatasetId))) throw failure('PROVIDER_RESPONSE_INVALID',ambiguous ? {ambiguous:true} : {});
  return {id:data.id,status:data.status,defaultDatasetId:data.defaultDatasetId || null,usageTotalUsd:Number.isFinite(data.usageTotalUsd) && data.usageTotalUsd>=0 ? data.usageTotalUsd : null};
}
// Public price collection is independent of ad jobs. Only use existing
// included credits. Never forward the account response or token to the actor.
export async function catalogCreditAvailable({env,fetcher,ceiling}){
  const options={env,fetcher,maxBytes:1024*1024};
  const [user,account]=await Promise.all([apiRequest('/users/me',options),apiRequest('/users/me/limits',options)]);
  const credits=user.value?.data?.plan?.monthlyUsageCreditsUsd;
  const {limits,current}=account.value?.data||{};
  const limit=limits?.maxMonthlyUsageUsd,spent=current?.monthlyUsageUsd;
  return [credits,limit,spent,ceiling].every(n=>Number.isFinite(n)&&n>=0)&&
    Math.min(limit,credits)-spent>=ceiling;
}

export async function startCatalogRun(body,{env,fetcher,ceiling}){
  const config=configured(env);
  if(!Number.isFinite(ceiling)||ceiling<0.01||ceiling>Math.min(0.02,config.maxRunUsd))throw failure('PROVIDER_BUDGET_REQUIRED');
  const params=new URLSearchParams({maxTotalChargeUsd:String(ceiling),timeout:'120',memory:'2048',
    waitForFinish:'0',restartOnError:'false',forcePermissionLevel:'LIMITED_PERMISSIONS'});
  const {value}=await apiRequest('/actors/apify~puppeteer-scraper/runs?'+params,
    {env,fetcher,method:'POST',body,maxBytes:1024*1024});
  return safeRun(value,true);
}

// A lost acknowledgement must never trigger a second paid start. Only attach
// an unambiguous run with this reservation's time, targets and exact actor code.
export async function findCatalogRun(body,startedAt,{env,fetcher}){
  if(!Number.isFinite(startedAt))throw failure('PROVIDER_SOURCE_INVALID');
  const start=startedAt-5000,end=startedAt+120000;
  const query=new URLSearchParams({offset:'0',limit:'2',startedAfter:new Date(start).toISOString(),startedBefore:new Date(end).toISOString()});
  const options={env,fetcher,maxBytes:1024*1024};
  const {value}=await apiRequest('/actors/apify~puppeteer-scraper/runs?'+query,options);
  const data=value?.data;
  if(!Array.isArray(data?.items)||data.count!==data.items.length||data.offset!==0||
    data.total!==1||data.items.length!==1)return null;
  const item=data.items[0],at=Date.parse(item?.startedAt);
  if(!Number.isFinite(at)||at<start||at>end||!RUN_ID.test(item.defaultKeyValueStoreId||''))return null;
  const run=safeRun({data:item});
  const {value:input}=await apiRequest('/key-value-stores/'+item.defaultKeyValueStoreId+'/records/INPUT',options);
  if(input?.pageFunction!==body.pageFunction||input.preNavigationHooks!==body.preNavigationHooks||
     input.proxyConfiguration?.apifyProxyCountry!=='TR'||input.ignoreSslErrors!==false||
     !Array.isArray(input.startUrls)||input.startUrls.length!==body.startUrls.length||
     !input.startUrls.every((entry,i)=>entry?.url===body.startUrls[i].url))return null;
  return run.id;
}

// Six URLs fit in one unfiltered response. Request a seventh row to detect
// overflow. Missing pagination requires independent dataset identity + count.
// Conflicting headers are never overridden. Ad pagination stays unchanged.
export async function getCatalogItems(id,{env,fetcher,expected}){
  if(!RUN_ID.test(id||'')||!Number.isInteger(expected)||expected<1||expected>6)throw failure('PROVIDER_ID_INVALID');
  const path='/datasets/'+id;
  const query=new URLSearchParams({format:'json',offset:'0',limit:String(expected+1),clean:'false'});
  const {value,headers}=await apiRequest(path+'/items?'+query,{env,fetcher});
  const invalid=reason=>{throw failure('PROVIDER_RESPONSE_INVALID',{reason})};
  if(!Array.isArray(value)||value.length>expected)invalid('shape');
  let missing=false;
  for(const [key,n] of [['offset',0],['count',value.length],['total',value.length]]){
    const raw=headers.get('x-apify-pagination-'+key);
    if(raw===null){missing=true;continue}
    if(!/^\d+$/.test(raw)||Number(raw)!==n)invalid('pagination_'+key);
  }
  if(missing){
    const {value:meta}=await apiRequest(path,{env,fetcher,maxBytes:1024*1024});
    if(meta?.data?.id!==id||meta.data.itemCount!==value.length)invalid('metadata');
  }
  return value;
}

// Keep raw actor logs, page content, request IDs and proxy details out of
// application logs. These fixed categories are only for a missed catalogue.
export async function catalogRunSignals(id,{env,fetcher}){
  if(!RUN_ID.test(id||''))throw failure('PROVIDER_ID_INVALID');
  const {value}=await apiRequest('/logs/'+id+'?tail=32768',{env,fetcher,asText:true,maxBytes:256*1024});
  const checks={
    policy_timeout:/CATALOG_POLICY_TIMEOUT/,
    navigation_failed:/CATALOG_NAVIGATION_FAILED/,
    render_timeout:/CATALOG_RENDER_TIMEOUT/,
    policy_unavailable:/CATALOG_POLICY_UNAVAILABLE|Policy unavailable|Failed to fetch robots|beforeNavigation.*timeout/i,
    policy_changed:/Policy (?:format|changed)/,
    timeout:/timed out|timeout|ERR_TIMED_OUT/i,
    proxy_failure:/ERR_(?:TUNNEL|PROXY)|proxy (?:auth|error|connection|failure)|407 Proxy/i,
    tls_failure:/ERR_(?:CERT|SSL)|TLS handshake/i,
    refused:/\b(?:403 Forbidden|429 Too Many Requests)\b|blocked by robots/i,
    unexpected_response:/Unverified catalogue response|Catalogue URL changed/i,
    mobile_markup:/catalogue cards|catalogue card|Oversized catalogue/i,
    superbox_markup:/Superbox (?:link|card|tier|field)/i,
    hook_error:/TypeError|SyntaxError|ReferenceError|is not a function/i,
    page_error:/Protocol error|Target closed|Page crashed/i,
    budget:/maximum total charge|budget exceeded|charge limit/i,
    crawl_started:/Starting the crawler|PuppeteerCrawler:.*Starting/i
  };
  return Object.keys(checks).filter(key=>checks[key].test(value));
}

async function startAdActor(source,{env,fetcher,maxUsd,onlyTotal}){
  const config = configured(env);
  if (!PAGE_ID.test(String(source?.page_id || ''))) throw failure('PROVIDER_SOURCE_INVALID');
  const ceiling=maxUsd??config.maxRunUsd;
  if(!Number.isFinite(ceiling)||ceiling<0.01||ceiling>config.maxRunUsd)throw failure('PROVIDER_BUDGET_REQUIRED');
  const body = {startUrls:[{url:adLibraryUrl(source,{allowKeyword:false})}],onlyTotal,includeAboutPage:false,isDetailsPerAd:false,enrichWithEcommerceData:false};
  const params = new URLSearchParams({waitForFinish:'0',timeout:onlyTotal?'60':'900',maxTotalChargeUsd:String(ceiling),restartOnError:'false'});
  // A create request is deliberately issued once. The caller persists a creation fence before invoking it.
  const {value} = await apiRequest('/actors/apify~facebook-ads-scraper/runs?'+params,{env,fetcher,method:'POST',body,maxBytes:1024*1024});
  return safeRun(value,true);
}
export function startProviderRun(source,{env=process.env,fetcher=fetch,maxUsd}={}){
  return startAdActor(source,{env,fetcher,maxUsd,onlyTotal:false});
}
export function startProviderCountRun(source,{env=process.env,fetcher=fetch,maxUsd}={}){
  return startAdActor(source,{env,fetcher,maxUsd,onlyTotal:true});
}

// The actor's count-only mode returns one source summary per input URL.
// Pagination totals from the creative dataset measure transport, not source coverage.
// The worker persists the accepted count run before polling. This reader never starts a run.
export async function readProviderSourceCount(source,run,{env=process.env,fetcher=fetch,maxUsd}={}){
  const config=configured(env),ceiling=maxUsd??config.maxRunUsd;
  if(!PAGE_ID.test(String(source?.page_id||'')))throw failure('PROVIDER_SOURCE_INVALID');
  if(!Number.isFinite(ceiling)||ceiling<0.01||ceiling>config.maxRunUsd)throw failure('PROVIDER_BUDGET_REQUIRED');
  if(run?.status!=='SUCCEEDED'||!RUN_ID.test(run.id||'')||!RUN_ID.test(run.defaultDatasetId||'')||
    !Number.isFinite(run.usageTotalUsd)||run.usageTotalUsd<0||run.usageTotalUsd>=ceiling)return null;
  const page=await getProviderItems(run.defaultDatasetId,{env,fetcher,limit:2});
  if(page.total!==1)return null;
  const row=page.items[0];
  if(!row||typeof row!=='object'||Array.isArray(row)||row.error||row.errorDescription||
    [row.isResultComplete,row.coverage_complete].some(v=>v!=null&&v!==true)||
    (row.totalCountIsMinimum!=null&&row.totalCountIsMinimum!==false)||
    row.adArchiveID||row.adArchiveId||row.ad_id||row.ad_archive_id)return null;
  if([row.pageId,row.pageID,row.page_id].some(id=>id!=null&&String(id)!==String(source.page_id)))return null;
  const urls=[row.inputUrl,row.url].filter(value=>value!=null);
  if(urls.some(value=>!sameAdLibraryQuery(value,source)))return null;
  const counts=[row.totalCount,row.totalAds,row.adCount,row.expected_ads].filter(value=>value!=null);
  if(!counts.length||!counts.every(value=>Number.isSafeInteger(value)&&value>=0&&value<=2147483647&&value===counts[0]))return null;
  // A zero can retire the entire page. Require explicit evidence tying it
  // to this page and its exact active/CY query, even for one-input jobs.
  if(counts[0]===0&&!urls.length)return null;
  return counts[0];
}
export async function getProviderRun(id, {env=process.env,fetcher=fetch} = {}) {
  if (!RUN_ID.test(String(id || ''))) throw failure('PROVIDER_ID_INVALID');
  const {value} = await apiRequest('/actor-runs/'+id,{env,fetcher,maxBytes:1024*1024});
  const run = safeRun(value);
  if (run.id !== id) throw failure('PROVIDER_RESPONSE_INVALID');
  return run;
}
// Reconcile a lost create response with read-only API calls. Never infer that
// no match means no charge, and never start/resurrect a replacement run here.
async function findAdActorRun(source,{createdAt,env,fetcher,onlyTotal}){
  const at=+new Date(createdAt);
  if(!Number.isFinite(at)||!PAGE_ID.test(String(source?.page_id||'')))throw failure('PROVIDER_SOURCE_INVALID');
  const start=at-5000,end=at+120000;
  const query=new URLSearchParams({offset:'0',limit:'4',startedAfter:new Date(start).toISOString(),startedBefore:new Date(end).toISOString()});
  const {value}=await apiRequest('/actors/apify~facebook-ads-scraper/runs?'+query,{env,fetcher,maxBytes:1024*1024});
  const data=value?.data;
  if(!data||!Array.isArray(data.items)||data.offset!==0||data.count!==data.items.length||!Number.isSafeInteger(data.total)||data.total<0)throw failure('PROVIDER_RESPONSE_INVALID');
  if(data.total>3||data.total!==data.items.length)throw failure('PROVIDER_MATCH_SEARCH_INCOMPLETE');
  const expectedUrl=new URL(adLibraryUrl(source,{allowKeyword:false}));expectedUrl.searchParams.sort();
  const matches=[],seen=new Set();
  for(const item of data.items){
    const run=safeRun({data:item}),started=+new Date(item.startedAt);
    if(seen.has(run.id)||!Number.isFinite(started)||started<start||started>end||!RUN_ID.test(item.defaultKeyValueStoreId||''))throw failure('PROVIDER_RESPONSE_INVALID');
    seen.add(run.id);
    const {value:input}=await apiRequest('/key-value-stores/'+item.defaultKeyValueStoreId+'/records/INPUT',{env,fetcher,maxBytes:1024*1024});
    if(!Array.isArray(input?.startUrls)||input.startUrls.length!==1||input.onlyTotal!==onlyTotal||input.includeAboutPage!==false||input.isDetailsPerAd!==false||input.enrichWithEcommerceData!==false)continue;
    if(['resultsLimit','maxItems','onlyAdsNewerThan','onlyAdsOlderThan'].some(key=>input[key]!=null))continue;
    let url;try{url=new URL(input.startUrls[0].url);url.searchParams.sort();}catch{continue;}
    if(url.href===expectedUrl.href)matches.push(run);
  }
  if(matches.length>1)throw failure('PROVIDER_MATCH_CONFLICT');
  return matches[0]??null;
}
export function findProviderRun(source,{createdAt,env=process.env,fetcher=fetch}={}){
  return findAdActorRun(source,{createdAt,env,fetcher,onlyTotal:false});
}
export function findProviderCountRun(source,{createdAt,env=process.env,fetcher=fetch}={}){
  return findAdActorRun(source,{createdAt,env,fetcher,onlyTotal:true});
}
export async function getProviderItems(datasetId, {offset=0,limit=100,env=process.env,fetcher=fetch} = {}) {
  if (!RUN_ID.test(String(datasetId || '')) || !Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>1000) throw failure('PROVIDER_ID_INVALID');
  const query = new URLSearchParams({format:'json',offset:String(offset),limit:String(limit),clean:'false'});
  const {value,headers} = await apiRequest('/datasets/'+datasetId+'/items?'+query,{env,fetcher});
  const integerHeader = name => {const raw=headers.get(name);return raw !== null && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;};
  const total=integerHeader('x-apify-pagination-total'),returnedOffset=integerHeader('x-apify-pagination-offset'),count=integerHeader('x-apify-pagination-count');
  if (!Array.isArray(value) || total===null || returnedOffset!==offset || count!==value.length || value.length>limit || offset+count>total || (!count && offset<total)) throw failure('PROVIDER_RESPONSE_INVALID');
  return {items:value,total,offset:returnedOffset,count};
}

export function safeProviderImageUrl(raw) {
  if (typeof raw !== 'string' || raw.length>8192) return null;
  try {
    const url=new URL(raw);
    if (url.protocol!=='https:' || url.username || url.password || (url.port && url.port!=='443') || !['fbcdn.net','fbsbx.com'].some(host=>url.hostname===host || url.hostname.endsWith('.'+host))) return null;
    url.hash='';
    return url.href;
  } catch {return null;}
}
const IMAGE_MIMES = new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif']);
function validImageBytes(bytes,mime) {
  if (mime==='image/jpeg') return bytes.length>=3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (mime==='image/png') return bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime==='image/gif') return /^(GIF87a|GIF89a)$/.test(bytes.subarray(0,6).toString('ascii'));
  if (mime==='image/webp') return bytes.subarray(0,4).toString('ascii')==='RIFF' && bytes.subarray(8,12).toString('ascii')==='WEBP';
  return mime==='image/avif' && bytes.subarray(4,8).toString('ascii')==='ftyp' && /avif|avis/.test(bytes.subarray(8,40).toString('ascii'));
}
export async function fetchProviderImage(asset, {fetcher=fetch} = {}) {
  if (!asset || !['image','video_preview'].includes(asset.kind) || !Array.isArray(asset.urls) || !asset.urls.length || asset.urls.length>10) throw failure('MEDIA_URL_MISSING');
  // Validate the entire alternatives list before sending any request.
  const urls=asset.urls.map(safeProviderImageUrl);
  if (urls.some(url=>!url)) throw failure('MEDIA_URL_INVALID');
  try {
    return await deadline(async signal => {
      let lastError=failure('MEDIA_DOWNLOAD_FAILED');
      for (const initial of urls) {
        let url=initial;
        try {
          for (let hop=0;hop<=3;hop++) {
            const response=await fetcher(url,{redirect:'manual',credentials:'omit',signal,headers:{Accept:'image/jpeg,image/png,image/webp,image/gif,image/avif'}});
            if ([301,302,303,307,308].includes(response.status)) {
              await response.body?.cancel?.().catch(()=>{});
              if (hop===3) throw failure('MEDIA_REDIRECT_LIMIT');
              const location=response.headers.get('location');
              try {url=location && safeProviderImageUrl(new URL(location,url).href);} catch {url=null;}
              if (!url) throw failure('MEDIA_URL_INVALID');
              continue;
            }
            if (!response.ok) {await response.body?.cancel?.().catch(()=>{});throw httpFailure(response.status,response.headers,'MEDIA');}
            const mime=String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (!IMAGE_MIMES.has(mime)) {await response.body?.cancel?.().catch(()=>{});throw failure('MEDIA_TYPE_INVALID');}
            const bytes=await limitedBody(response,8*1024*1024,signal);
            if (!validImageBytes(bytes,mime)) throw failure('MEDIA_TYPE_INVALID');
            return {bytes,mime,url};
          }
        } catch (error) {
          if (['MEDIA_AUTH_FAILED','MEDIA_ACCESS_DENIED','MEDIA_RATE_LIMITED','MEDIA_URL_INVALID','MEDIA_REDIRECT_LIMIT','REQUEST_TIMEOUT'].includes(error?.code)) throw error;
          if(error?.http_status===503&&error.retry_after_ms)throw failure('MEDIA_DOWNLOAD_FAILED',{...providerHttpDiagnostics(error),retry_after_ms:error.retry_after_ms});
          lastError=failure(error?.code === 'RESPONSE_TOO_LARGE' ? 'MEDIA_TOO_LARGE' : error?.code==='MEDIA_TYPE_INVALID' ? 'MEDIA_TYPE_INVALID' : 'MEDIA_DOWNLOAD_FAILED',providerHttpDiagnostics(error));
        }
      }
      throw lastError;
    });
  } catch (error) {
    if (/^MEDIA_[A-Z_]+$/.test(error?.code || '')) throw error;
    throw failure(error?.code==='REQUEST_TIMEOUT' ? 'MEDIA_TIMEOUT' : 'MEDIA_DOWNLOAD_FAILED');
  }
}
