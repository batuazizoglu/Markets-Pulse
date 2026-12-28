import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {JSDOM} from 'jsdom';
import {catalogActorInput} from '../src/official-catalog-actor.js';
import {KKTCELL_SOURCES,parseCatalog} from '../src/kktcell-benchmark.js';
import {HOME_INTERNET_SOURCES,parserFor,parseDynamicLifecellVariant} from '../src/home-internet.js';

const hub=HOME_INTERNET_SOURCES.find(s=>s.slug==='kktcell-superbox');
const detail=HOME_INTERNET_SOURCES.find(s=>s.slug==='lifecell-digital-superbox');
const urls=[...KKTCELL_SOURCES,hub,detail].map(s=>s.url);
const input=catalogActorInput(urls);
// Execute the actual serialized functions, with no imported bindings.
const [prepare]=runInNewContext(input.preNavigationHooks,{URL});
const extract=runInNewContext('('+input.pageFunction+')');
const policies=[
  'User-agent: *\r\nAllow: /\r\nDisallow: /hesabim/\r\nDisallow: /Account/\r\nUser-agent: Googlebot\r\nAllow: /',
  'User-agent: *\nAllow: /\n# comment\nDisallow: /admin\nDisallow: /nimbus-api\nDisallow: /api\nSitemap: https://www.lifecelldigital.com/sitemap.xml'
];
const policyResponse=(url,text,status=200)=>({url:()=>url,status:()=>status,text:()=>text});

test('only exact public catalogue URLs are allowed and each is requested at most once',()=>{
  assert.deepEqual(input.startUrls,urls.map(url=>({url})));
  assert.equal(input.maxRequestRetries,0);
  assert.equal(input.maxPagesPerCrawl,6);
  assert.equal(input.maxResultsPerCrawl,6);
  assert.equal(input.linkSelector,'');
  assert.equal(input.clickableElementsSelector,'');
  assert.deepEqual(input.proxyConfiguration,{useApifyProxy:true,apifyProxyGroups:['RESIDENTIAL'],apifyProxyCountry:'TR'});
  assert.equal(input.ignoreSslErrors,false);
  assert.equal(input.ignoreCorsAndCsp,false);
  assert.equal(catalogActorInput([detail.url]).pageFunction,input.pageFunction);
  for(const invalid of [[],[hub.url,hub.url],[{url:hub.url}],[hub.url+'?foo=1'],[hub.url+'#x'],
    ['https://www.kktcell.com/'],['https://user@www.kktcell.com/faturali'],['http://www.kktcell.com/faturali'],
    [detail.info_url],['https://www.kktcell.com.evil.example/faturali']]){
    assert.throws(()=>catalogActorInput(invalid),/Invalid catalogue/);
  }
});

test('navigation hooks permit only the requested document and essential Lifecell requests',async()=>{
  for(const url of [hub.url,detail.url]){
    let intercept,js;
    const request={url};
    const page={setJavaScriptEnabled:v=>{js=v},setBypassServiceWorker(){},setRequestInterception(){},
      goto:(target,options)=>{
        assert.equal(target,new URL(url).origin+'/robots.txt');
        assert.ok(options.timeout<=9000);
        assert.equal(js,false);
        return policyResponse(target,policies[Number(url===detail.url)]);
      },
      mainFrame:()=>1,on:(event,fn)=>{if(event==='request')intercept=fn}};
    await prepare({request,page});
    assert.equal(js,url===detail.url);
    assert.equal(request.noRetry,true);
    const permits=(target,type='document',frame=1,chain=[])=>{
      let permitted;
      intercept({isInterceptResolutionHandled:()=>false,isNavigationRequest:()=>type==='document',
        resourceType:()=>type,url:()=>target,frame:()=>frame,method:()=>'GET',redirectChain:()=>chain,
        continue:async()=>{permitted=true},abort:async()=>{permitted=false}});
      return permitted;
    };
    assert.ok(permits(url));
    assert.equal(permits(url,'document',2),false);
    assert.equal(permits(url,'document',1,[{}]),false);
    assert.equal(permits(KKTCELL_SOURCES[0].url),false);
    assert.equal(permits('https://www.lifecelldigital.com/app.js','script'),js);
    assert.equal(permits('https://www.lifecelldigital.com/banner.png','image'),false);
    assert.equal(permits('https://www.lifecelldigital.com.bad.example/a','xhr'),false);
    assert.equal(permits('http://www.lifecelldigital.com/app.js','script'),false);
  }
});

test('check policy over the same connection once per host and fail closed on changes, errors or redirects',async()=>{
  const [check]=runInNewContext(input.preNavigationHooks,{URL});
  let calls=0;
  const page={setJavaScriptEnabled(){},setBypassServiceWorker(){},setRequestInterception(){},on(){},
    goto:target=>{calls++;return policyResponse(target,policies[0])}};
  await Promise.all(urls.slice(0,5).map(url=>check({request:{url},page})));
  assert.equal(calls,1);
  for(const goto of [
    target=>policyResponse(target,'User-agent: *\nDisallow: /'),
    target=>policyResponse(target,policies[0]+'\nUser-agent: *\nDisallow: /faturali'),
    target=>policyResponse(target,policies[0],429),
    target=>policyResponse(target,'<html>login</html>'),
    ()=>policyResponse('https://example.com/robots.txt',policies[0]),
    ()=>{throw Error('timeout')}
  ]){
    const [prepare]=runInNewContext(input.preNavigationHooks,{URL});
    await assert.rejects(prepare({request:{url:hub.url},page:{...page,goto}}),/Policy|timeout/);
  }
});

async function read(url,html,status=200,final=url){
  const {window}=new JSDOM(html,{url,runScripts:'outside-only'});
  Object.defineProperty(window.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
  const evaluate=(fn,...args)=>window.eval('('+fn.toString()+')')(...args);
  const page={url:()=>final,evaluate,waitForFunction:fn=>{if(!evaluate(fn))throw new Error('No tiers')}};
  try{return await extract({page,request:{url,loadedUrl:final},response:{statusCode:status}})}
  finally{window.close()}
}

test('mobile extraction retains the product key, benefits and active price without third-party markup',async()=>{
  const source=KKTCELL_SOURCES.find(s=>s.slug==='kktcell-faturali');
  const raw='<a class="pk-item-card" href="/paketler/faturali/test" onclick="secret()">'+
    '<div>Test Faturalı</div><span>20<sup>GB</sup></span> İnternet <img src="/tracking"><script>secret()</script>'+
    '<span class="pk-card-price">899 TL</span><span class="pk-card-price active-price">799<sup>TL/AY</sup></span>'+
    '<form>secret</form></a><a href="/unused">secret</a>';
  const result=await read(source.url,raw);
  assert.equal(result.url,source.url);
  assert.equal(new Date(result.observed_at).toISOString(),result.observed_at);
  assert.doesNotMatch(result.html,/secret|tracking|onclick|899|form|script/);
  const rows=parseCatalog(result.html,source);
  assert.deepEqual(rows.map(x=>[x.product_url,x.data_gb,x.price_try]),[['/paketler/faturali/test',20,799]]);
  for(const code of [403,429,500])await assert.rejects(read(source.url,raw,code),/Unverified/);
  await assert.rejects(read(source.url,raw,200,hub.url),/Unverified/);
  await assert.rejects(read(source.url,'<form>Login required</form>'),/No catalogue/);
});

test('both Superbox datasets can be read independently by the server parsers',async()=>{
  const tiers=[[50,1400],[100,1700],[200,2500],[300,3900]];
  const popular=tiers.map(([speed,price],i)=>
    '<a class="c-home-superbox-pack" href="https://online.lifecelldigital.com/ev-interneti-basvurusu?priceId='+i+'&amp;tracking=x">'+
    '<div class="c-h-pack-title">Superbox 5G Evinde</div><div class="c-h-pack-benefits">'+speed+' Mbps 12 Ay Taahhüt</div>'+
    '<span class="active-price"><span>'+price+'</span><sup>TL/AY</sup></span></a>').join('');
  const cards=tiers.map(([speed,price])=>'<div class="package-card"><div class="package-title">Superbox 5G Evinde</div> '+
    speed+' Mbps '+price+' TL/AY 12 Aylık Abonelik</div>').join('');
  const {html}=await read(hub.url,popular);
  const {variants}=await read(detail.url,cards+'<footer>secret</footer>');
  assert.equal((await read(detail.url,cards.replaceAll('package-card','home-internet-card'))).variants.length,4);
  assert.doesNotMatch(html,/tracking/);
  assert.doesNotMatch(JSON.stringify(variants),/secret/);
  for(const rows of [parserFor(hub,html).products,Array.from(variants).flatMap(v=>parseDynamicLifecellVariant(detail,v,true))])
    assert.deepEqual(rows.map(p=>[p.speed_down_mbps,p.price_monthly_try]),tiers);
  await assert.rejects(read(detail.url,cards.replace('50 Mbps','?')),/No tiers/);
  await assert.rejects(read(hub.url,popular.replace('priceId','notPriceId')),/Invalid Superbox link/);
});
