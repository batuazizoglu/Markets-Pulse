import {setTimeout as delay} from 'node:timers/promises';
import {catalogCreditAvailable, catalogRunSignals, startCatalogRun, getProviderRun, getCatalogItems, findCatalogRun} from './ad-provider-client.js';
import {catalogActorInput} from './official-catalog-actor.js';
import {createCatalogStore} from './catalog-reservations.js';
import {detailPage,popularPage} from './local-chrome-pages.js';

const ceiling=0.02;
const validAge=(page,now)=>Number.isFinite(Date.parse(page?.observed_at))&&
  now-Date.parse(page.observed_at)>=-30000&&now-Date.parse(page.observed_at)<3600000;

// Only accept one timely observation of each exact public URL. The owning
// parsers validate the commercial fields again, just as on direct transport.
export function catalogEvidence(items,sources,startedAt,now){
  const pages={};
  for(const source of sources){
    const hits=items.filter(i=>i?.url===source.url);
    const item=hits[0];
    if(hits.length!==1||item['#error']||item.error||item['#debug']?.errorMessages?.length||
       !validAge(item,now)||Date.parse(item.observed_at)<startedAt-30000)continue;
    const {url,observed_at,variants,html}=item;
    if(source.slug===detailPage.slug){
      if(Array.isArray(variants)&&variants.length>=4&&variants.length<=100)
        pages[source.slug]={url,observed_at,variants};
    }else if(typeof html==='string'&&html.length>0&&html.length<=700000&&!/<(?:script|iframe|form|input)\b/i.test(html)){
      pages[source.slug]={url,observed_at,html};
    }
  }
  return pages;
}

export function createCloudReader({store,mobile,env=process.env,fetcher=fetch,now=Date.now,wait=delay,log=console.log}){
  const sources=[...mobile,popularPage,detailPage];
  const options={env,fetcher,ceiling};
  let pending;
  const codeOf=e=>/^PROVIDER_[A-Z_]+$/.test(e?.code)?e.code:'READ_FAILED';
  // Apify can finish a run before its dataset counters have converged.
  // Retry only transient reads, with the last attempt beyond the 5s window.
  async function get(stage,read){
    for(let i=0;;i++){
      try{return await read()}catch(error){
        const code=codeOf(error);
        const retry=i<2&&['PROVIDER_RESPONSE_INVALID','PROVIDER_TIMEOUT','PROVIDER_CONNECTION_FAILED','PROVIDER_UNAVAILABLE'].includes(code);
        log('[catalog-cloud]',JSON.stringify({stage,code,reason:error.reason,attempt:i+1,retry}));
        if(!retry)throw error;
        await wait(i===0?1250:4500);
      }
    }
  }
  async function collect(){
    const body=catalogActorInput(sources.map(s=>s.url));
    const hour=new Date(now()).toISOString().slice(0,13);
    const retry=env.MP_CATALOG_RETRY_HOUR===hour;
    const existing=await store.current?.();
    let id,start,run;
    if(existing&&(!retry||existing.retry)){
      if(existing.finished||!existing.startedAt)return {};
      id=existing.id;
      start=+new Date(existing.startedAt);
      let runId=existing.runId;
      if(!runId){
        // A different replica may still be waiting for its POST acknowledgement.
        if(now()-start<30000)return {};
        runId=await get('reconcile',()=>findCatalogRun(body,start,options));
        if(!runId||!await store.attach(id,runId))return {};
      }
      log('[catalog-cloud]',JSON.stringify({resumed:true}));
      run=await get('resume',()=>getProviderRun(runId,options));
    }else{
      if(!await get('credit',()=>catalogCreditAvailable(options))){
        log('[catalog-cloud] credits unavailable');
        return {};
      }
      // Never cross an hour with a stale credit check or replay a POST.
      if(new Date(now()).toISOString().slice(0,13)!==hour)return {};
      id=await store.reserve(retry?{retryHour:hour}:undefined);
      if(!id)return {};
      log('[catalog-cloud]',JSON.stringify({reserved:true,retry,cap_usd:ceiling}));
      start=now();
      try{run=await startCatalogRun(body,options)}
      catch(error){
        log('[catalog-cloud]',JSON.stringify({stage:'start',code:codeOf(error),ambiguous:!!error.ambiguous}));
        return {};
      }
      if(store.attach&&!await store.attach(id,run.id))return {};
    }
    const running=()=>['READY','RUNNING','TIMING-OUT','ABORTING'].includes(run.status);
    for(let i=0;i<34&&running();i++){
      await wait(4000);
      run=await get('poll',()=>getProviderRun(run.id,options));
    }
    const cost=run.usageTotalUsd;
    const summary={status:run.status,usage_usd:cost,cap_usd:ceiling};
    const signals=()=>catalogRunSignals(run.id,options).catch(()=>['log_unavailable']);
    if(!['SUCCEEDED','TIMED-OUT'].includes(run.status)||!run.defaultDatasetId||cost==null||cost>ceiling){
      summary.signals=await signals();
      log('[catalog-cloud]',JSON.stringify(summary));
      if(!running()&&(!['SUCCEEDED','TIMED-OUT'].includes(run.status)||cost>ceiling))await store.finish?.(id,run.id);
      return {};
    }
    let items;
    try{
      items=await get('dataset',async()=>{
        const result=await getCatalogItems(run.defaultDatasetId,{...options,expected:sources.length});
        if(!result.length)throw Object.assign(Error('empty'),{code:'PROVIDER_RESPONSE_INVALID',reason:'empty'});
        return result;
      });
    }catch(error){
      log('[catalog-cloud]',JSON.stringify({...summary,code:codeOf(error),signals:await signals()}));
      return {};
    }
    const pages=catalogEvidence(items,sources,start,now());
    const accepted=Object.keys(pages);
    if(accepted.length<sources.length)summary.signals=await signals();
    log('[catalog-cloud]',JSON.stringify({...summary,items:items.length,accepted}));
    if(!accepted.length)await store.finish?.(id,run.id);
    else if(!await store.save(id,pages,cost))return {};
    return pages;
  }
  return async function read(source){
    if(!sources.some(s=>s.slug===source.slug&&s.url===source.url))return null;
    try{
      const cached=await store.read(source.slug);
      if(cached?.url===source.url&&validAge(cached,now()))return cached;
      if(!pending)pending=collect().catch(error=>{log('[catalog-cloud]',codeOf(error));return {}}).finally(()=>{pending=null});
      const result=(await pending)[source.slug]??await store.read(source.slug);
      return result?.url===source.url&&validAge(result,now())?result:null;
    }catch(error){
      const code=/^PROVIDER_[A-Z_]+$/.test(error?.code)?error.code:'READ_FAILED';
      log('[catalog-cloud]',code);
      return null;
    }
  };
}

let reader,cloudStore;
export function configureCatalogCloud(pool,mobile){
  if(process.env.MP_CATALOG_APIFY==='true'&&process.env.RAILWAY_ENVIRONMENT_NAME==='production'){
    cloudStore=createCatalogStore(pool);
    reader=createCloudReader({store:cloudStore,mobile});
  }
}
export const readCloudCatalog=source=>reader?.(source)??null;

export async function catalogRecoveryPending(){
  const slot=await cloudStore?.current();
  return Boolean(slot?.startedAt&&!slot.finished);
}
