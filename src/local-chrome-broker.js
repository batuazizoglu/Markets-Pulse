import {randomBytes,timingSafeEqual} from 'node:crypto';
import {CHROME_PAGES} from './local-chrome-pages.js';

const hexKey=/^[0-9a-f]{64}$/;
const samePage=(a,b)=>a.slug===b.slug&&a.revision===b.revision&&a.url===b.url;

// A waiting scan owns the job. No catalogue or credentials are persisted, and
// a missing helper must not delay the normal hourly scans.
export function createLocalChromeBroker({token=process.env.MP_LOCAL_CHROME_TOKEN,now=Date.now,timeoutMs=90000}={}){
  const key=typeof token==='string'&&hexKey.test(token)?Buffer.from(token,'hex'):null;
  const jobs=new Map();
  let lastPoll=-Infinity;

  function authorize(req,res,next){
    res.set('Cache-Control','no-store');
    if(!key)return res.status(404).end();
    if(req.get('Origin')!==undefined)return res.status(403).end();
    const bearer=/^Bearer ([0-9a-f]{64})$/.exec(req.get('Authorization')||'');
    if(!bearer||!timingSafeEqual(key,Buffer.from(bearer[1],'hex')))return res.status(401).end();
    next();
  }
  function live(job){
    const age=now()-job.created;
    if(age>=0&&age<timeoutMs)return true;
    job.finish(null);
    return false;
  }
  async function request({slug,revision,url}){
    const created=now(),page={slug,revision,url};
    if(!key||created<lastPoll||created-lastPoll>25000||!CHROME_PAGES.some(p=>samePage(p,page)))return null;
    for(const job of jobs.values())if(live(job)&&samePage(job.page,page))return null;
    const id=randomBytes(32).toString('hex');
    return new Promise(resolve=>{
      function finish(evidence){
        clearTimeout(timer);
        jobs.delete(id);
        resolve(evidence);
      }
      const timer=setTimeout(()=>finish(null),timeoutMs);
      jobs.set(id,{page:Object.freeze({id,...page}),created,claimed:false,finish});
    });
  }
  function register(app){
    app.post('/api/local-chrome/claim',authorize,(_req,res)=>{
      lastPoll=now();
      for(const job of jobs.values()){
        if(!live(job)||job.claimed)continue;
        job.claimed=true;
        return res.json(job.page);
      }
      res.status(204).end();
    });
    app.post('/api/local-chrome/result',authorize,(req,res)=>{
      const {id,evidence}=req.body||{};
      const job=jobs.get(id);
      if(!job||!job.claimed||!live(job)||!samePage(job.page,req.body))return res.status(409).end();
      if(evidence!==null&&(typeof evidence!=='object'||Array.isArray(evidence)))return res.status(400).end();
      try{
        if(Buffer.byteLength(JSON.stringify(evidence))>128*1024)return res.status(413).end();
      }catch{return res.status(400).end()}
      job.finish(evidence);
      res.status(204).end();
    });
  }
  return {register,request};
}

export const localChrome=createLocalChromeBroker();
