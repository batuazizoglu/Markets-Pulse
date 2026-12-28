import {setTimeout as delay} from 'node:timers/promises';
import {catalogCreditAvailable, startCatalogRun, getProviderRun, getProviderItems} from './ad-provider-client.js';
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
  async function collect(){
    const body=catalogActorInput(sources.map(s=>s.url));
    if(!await catalogCreditAvailable(options)){
      log('[catalog-cloud] credits unavailable');
      return {};
    }
    // Reserve BEFORE the single create request. Never repeat an ambiguous POST.
    const id=await store.reserve();
    if(!id)return {};
    const start=now();
    let run=await startCatalogRun(body,options);
    for(let i=0;i<34&&['READY','RUNNING'].includes(run.status);i++){
      await wait(4000);
      run=await getProviderRun(run.id,options);
    }
    const cost=run.usageTotalUsd;
    const summary={status:run.status,usage_usd:cost,cap_usd:ceiling};
    if(run.status!=='SUCCEEDED'||!run.defaultDatasetId||cost==null||cost>ceiling){
      log('[catalog-cloud]',JSON.stringify(summary));
      return {};
    }
    const {items,total}=await getProviderItems(run.defaultDatasetId,{...options,limit:sources.length+1});
    if(total!==items.length||total>sources.length)return {};
    const pages=catalogEvidence(items,sources,start,now());
    const accepted=Object.keys(pages);
    log('[catalog-cloud]',JSON.stringify({...summary,items:total,accepted}));
    if(accepted.length)await store.save(id,pages,cost);
    return pages;
  }
  return async function read(source){
    if(!sources.some(s=>s.slug===source.slug&&s.url===source.url))return null;
    try{
      const cached=await store.read(source.slug);
      if(cached?.url===source.url&&validAge(cached,now()))return cached;
      if(!pending)pending=collect().finally(()=>{pending=null});
      const result=(await pending)[source.slug];
      return result?.url===source.url&&validAge(result,now())?result:null;
    }catch(error){
      const code=/^PROVIDER_[A-Z_]+$/.test(error?.code)?error.code:'READ_FAILED';
      log('[catalog-cloud]',code);
      return null;
    }
  };
}

let reader;
export function configureCatalogCloud(pool,mobile){
  if(process.env.MP_CATALOG_APIFY==='true'&&process.env.RAILWAY_ENVIRONMENT_NAME==='production')
    reader=createCloudReader({store:createCatalogStore(pool),mobile});
}
export const readCloudCatalog=source=>reader?.(source)??null;
