import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import puppeteer from 'puppeteer';
import {CHROME_PAGES,captureChromeEvidence} from '../src/local-chrome-pages.js';

const endpoint='https://www.marketspulse.cloud/api/local-chrome/';
const key=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function localPage(job){
  const page=CHROME_PAGES.find(p=>p.slug===job?.slug&&p.url===job.url&&p.revision===job.revision);
  if(!page)throw new Error('Bilinmeyen kaynak veya kaynak sürümü');
  return page;
}

function allowed(req,page,target){
  if(req.isNavigationRequest())return req.frame()===page.mainFrame()&&req.url()===target.url;
  if(!['script','stylesheet','xhr','fetch','preflight'].includes(req.resourceType()))return false;
  try{
    const url=new URL(req.url());
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
      /(^|\.)(?:lifecelldigital|kktcell)\.com$/.test(url.hostname);
  }catch{return false}
}

export async function captureTarget(job,{launch=options=>puppeteer.launch(options),read=captureChromeEvidence,timeoutMs=65000}={}){
  const target=localPage(job);
  // Use Chrome's sandbox, a fresh Puppeteer profile and a private pipe.
  // The token stays in the Node process and never enters a page or Chrome.
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
    /^(PATH|HOME|TEMP|TMP|TMPDIR|LANG|LC_ALL|SYSTEMROOT|APPDATA|LOCALAPPDATA|USERPROFILE|XDG_RUNTIME_DIR)$/i.test(name)));
  const controller=new AbortController();
  async function collect(browser){
    const page=await browser.newPage();
    await page.setViewport({width:1440,height:1200,deviceScaleFactor:1});
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    page.on('request',req=>{
      (allowed(req,page,target)?req.continue():req.abort()).catch(()=>{});
    });
    const response=await page.goto(target.url,{waitUntil:'domcontentloaded',timeout:25000});
    if(!response?.ok()||response.url()!==target.url||page.url()!==target.url)throw new Error('Kaynak doğrulanamadı');
    const evidence=await read(page,target);
    if(page.url()!==target.url)throw new Error('Kaynak adresi değişti');
    return evidence;
  }
  let browser,timer;
  function close(){
    const active=browser;
    browser=null;
    return active?.close().catch(()=>{});
  }
  async function run(){
    browser=await launch({browser:'chrome',channel:'chrome',headless:true,pipe:true,env,signal:controller.signal,
      ignoreDefaultArgs:['--disable-popup-blocking'],downloadBehavior:{policy:'deny'},timeout:15000});
    try{
      if(!controller.signal.aborted)return await collect(browser);
    }finally{await close()}
  }
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();close();reject(new Error('Yerel Chrome zaman aşımı'))},timeoutMs);
  });
  try{return await Promise.race([run(),deadline])}
  finally{clearTimeout(timer)}
}

export async function pollOnce({token,fetchImpl=fetch,capture=captureTarget}){
  if(!key(token))throw new Error('MP_LOCAL_CHROME_TOKEN geçersiz');
  const post=(route,body)=>fetchImpl(endpoint+route,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(body)
  });
  const claim=await post('claim',{});
  if(claim.status===204)return false;
  if(claim.status!==200)throw new Error('Görev alınamadı');
  const job=await claim.json();
  if(!key(job?.id))throw new Error('Görev kimliği geçersiz');
  const target=localPage(job);
  let evidence;
  try{evidence=await capture(target)}catch{evidence=null}
  const {slug,url,revision}=target;
  const result=await post('result',{id:job.id,slug,url,revision,evidence});
  if(result.status!==204)throw new Error('Sonuç kabul edilmedi');
  return true;
}

export async function main(args,{token=process.env.MP_LOCAL_CHROME_TOKEN,capture=captureTarget,poll=pollOnce,log=console.log}={}){
  if(args.length===1&&args[0]==='--check'){
    let failed=false;
    for(const page of CHROME_PAGES){
      try{
        const evidence=await capture(page);
        const count=evidence.variants?.length??evidence.cards?.length;
        if(!count&&!evidence.accessible)throw new Error();
        log(page.url,count?count+' kart okundu':'Tanıtım erişilebilir');
      }catch{failed=true;log(page.url,'Doğrulanamadı')}
    }
    return failed?1:0;
  }
  if(args.length||!key(token)){
    log('MP_LOCAL_CHROME_TOKEN için 64 küçük onaltılık karakter gerekli. Yerel deneme için --check kullanın.');
    return 1;
  }
  log('Yerel Chrome hazır. Durdurmak için Ctrl+C kullanın.');
  const active=new Set();
  let failures=0;
  for(;;){
    if(active.size<2){
      const task=poll({token,capture}).then(()=>{failures=0},()=>{
        failures=Math.min(3,failures+1);
        log('Yerel tarama bağlantısı kurulamadı. Otomatik tekrar denenecek.');
      }).finally(()=>active.delete(task));
      active.add(task);
    }
    await wait(10000*2**failures);
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  process.exitCode=await main(process.argv.slice(2));
}
