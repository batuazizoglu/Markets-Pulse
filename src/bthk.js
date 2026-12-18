import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {requireOperationalAdmin} from './operational-access.js';
import {requireUserMutationOrigin} from './admin-users.js';
import * as ingestion from './bthk-monitor.js';
import {bthkContext,bthkAnalysis} from './bthk-context.js';

const archive = JSON.parse(readFileSync(new URL('./bthk-archive.json', import.meta.url), 'utf8'));
const prior = archive.reports.at(-1);
const fingerprint = item => createHash('sha256').update(JSON.stringify(item)).digest('hex');
const enabled = value => value === 'true';
const pct = r => (100 * r.active[0] / (r.active[0] + r.active[1])).toFixed(2).replace('.', ',');

function digest(r, previous, analysis) {
  const subject = `BTHK ${r.key.replace('-', ' ')} · Pazar payı raporu`;
  const lines = [
    `KKTCELL aktif hat payı %${pct(r)}${previous ? ` (önceki çeyrek %${pct(previous)})` : ''}.`,
    `Başarılı numara taşıma işlemi ${r.ports.toLocaleString('tr-TR')}.`,
    r.subscribers.Lifecell != null && `Lifecell abone payı %${r.subscribers.Lifecell.toLocaleString('tr-TR')}.`,
    analysis && `Yapay zekâ değerlendirmesi — ${analysis.summary}`,
    `Kaynak · ${r.url}`
  ].filter(Boolean);
  const esc = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return {subject,textContent:lines.join('\n\n'),
    htmlContent:`<h2>${esc(subject)}</h2>${lines.map(line=>`<p>${esc(line)}</p>`).join('')}`};
}

// Never retry an email with unknown delivery. Checks and analysis can recover.
async function claim(pool, kind, id, ttl) {
  const {rows} = await pool.query(`INSERT INTO bthk_operations (kind, token) VALUES ($1,$2)
    ON CONFLICT(kind,token) DO UPDATE SET started_at=now(), state='working', output=NULL
    WHERE bthk_operations.kind <> 'notify'
    AND bthk_operations.started_at < now() - $3::int * interval '1 second'
    AND (bthk_operations.kind='check' OR bthk_operations.state <> 'ok')
    RETURNING token`,[kind,id,ttl]);
  return rows.length > 0;
}
const finish = (pool,kind,id,state,value=null) => pool.query(
  'UPDATE bthk_operations SET state=$3,output=$4::jsonb WHERE kind=$1 AND token=$2',
  [kind,id,state,JSON.stringify(value)]
);
const read = async (pool,kind,id) => (await pool.query(
  'SELECT state,started_at,output FROM bthk_operations WHERE kind=$1 AND token=$2',[kind,id]
)).rows[0];

export function registerBthkRoutes(app,pool,{env=process.env, mail, monitor=ingestion,
  context=bthkContext, analyze=bthkAnalysis, exporter=()=>import('./bthk-export.js')}={}) {
  const auto = enabled(env.BTHK_DAILY_ENABLED);
  const ai = enabled(env.BTHK_AI_ENABLED) && Boolean(env.OPENAI_API_KEY?.trim());
  const recipients = [...new Set((env.BTHK_NOTIFY_TO || '').split(',').map(s=>s.trim()).filter(Boolean))];
  const notify = enabled(env.BTHK_NOTIFY_ENABLED) && recipients.length > 0 &&
    recipients.every(e=>/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(e));
  let ready, busy = 0;
  function initialize() {
    return ready ||= (async () => {
      await monitor.ensureBthkSchema(pool);
      await pool.query(`CREATE TABLE IF NOT EXISTS bthk_operations (
        kind text NOT NULL, token text NOT NULL, state text NOT NULL DEFAULT 'working',
        started_at timestamptz NOT NULL DEFAULT now(), output jsonb, PRIMARY KEY(kind,token))`);
    })().catch(e=>{ready=null;throw e});
  }
  async function check() {
    await initialize();
    if (!await claim(pool,'check','latest',600)) return {recent:true};
    try {
      const result = await monitor.checkBthkReports(pool,{prior});
      const stats = {checked:result.checked, staged:result.staged.length, unchanged:result.unchanged};
      await finish(pool,'check','latest','ok',stats);
      return stats;
    } catch (e) {
      await finish(pool,'check','latest','error');
      throw e;
    }
  }
  async function snapshot(admin=false) {
    await initialize();
    const items = await monitor.listBthkReports(pool,{admin});
    const approved = items.filter(i=>i.status==='approved' && i.report).map(i=>i.report);
    const reports = [...archive.reports,...approved].sort((a,b)=>a.key.localeCompare(b.key));
    if (!admin) return {...archive,reports};
    return {...archive,reports,admin:{
      auto,ai,notify,latest:await read(pool,'check','latest'),
      queue:items.filter(i=>i.status!=='approved').map(({key,url,report,issues,hash,status})=>({key,url,report,issues,hash,status}))
    }};
  }
  const route = handler => async (req,res) => {
    res.set('Cache-Control','private, no-store');
    if (!req.appUser) return res.sendStatus(401);
    try { await handler(req,res) }
    catch (e) {
      const status = e.message === 'BTHK_AI_RATE_LIMIT' ? 429 : [400,409,429].includes(e.status) ? e.status : 503;
      const code = String(e.message).match(/^BTHK_AI_[A-Z_]+$/)?.[0] || 'BTHK_UNAVAILABLE';
      console.warn('[bthk]',code,status);
      res.status(status).json({code});
    }
  };
  const mutation = [requireOperationalAdmin,requireUserMutationOrigin];
  app.get('/api/bthk/reports',route(async (req,res)=>{
    try { res.json(await snapshot(req.appUser.role==='admin')) }
    catch { res.json({...archive,archiveOnly:true}) }
  }));

  async function period(key) {
    const {reports}=await snapshot();
    const index=reports.findIndex(r=>r.key===key);
    if(index<0)return null;
    const report=reports[index],previous=reports[index-1];
    return {report,previous,token:fingerprint([report,previous])};
  }
  async function generate({report,previous,token}) {
    if (!ai) throw new Error('BTHK_AI_NOT_CONFIGURED');
    const saved=await read(pool,'analysis',token);
    if (saved?.state==='ok') return saved.output;
    if (!await claim(pool,'analysis',token,300)) throw Object.assign(new Error('BTHK_AI_RATE_LIMIT'),{status:429});
    try {
      const value=await analyze(report,previous,await context(pool,report),{env});
      await finish(pool,'analysis',token,'ok',value);
      return value;
    } catch(e) { await finish(pool,'analysis',token,'error'); throw e }
  }
  app.get('/api/bthk/:key/context',route(async (req,res)=>{
    const item=await period(req.params.key);
    if (!item) return res.sendStatus(404);
    const [events,saved]=await Promise.all([context(pool,item.report),read(pool,'analysis',item.token)]);
    res.json({...events,analysis:saved?.state==='ok'?saved.output:null});
  }));
  app.post('/api/bthk/:key/analysis',...mutation,route(async (req,res)=>{
    const item=await period(req.params.key);
    if(!item)return res.sendStatus(404);
    res.json({analysis:await generate(item)});
  }));
  app.post('/api/bthk/check',...mutation,route(async (req,res)=>res.json(await check())));
  app.post('/api/bthk/:key/approve',...mutation,route(async (req,res)=>{
    await initialize();
    // A changed notification or AI setting requires reviewing the new effects.
    if ((req.body?.ai ?? false)!==ai || (req.body?.notify ?? false)!==notify) {
      return res.status(409).json({code:'BTHK_SETTINGS_CHANGED'});
    }
    const approved=await monitor.approveBthkReport(pool,req.params.key,{prior,hash:req.body.hash,actor:req.appUser.id});
    const result={approved:true,analysis:'off',email:'off'};
    // Publishing is final even when a downstream optional service is unavailable.
    try {
      const item=await period(approved.key);
      let analysis;
      if (ai) {
        try { analysis=await generate(item); result.analysis='ok' }
        catch { result.analysis='error' }
      }
      if (notify && await claim(pool,'notify',approved.hash,0)) {
        result.email='unknown';
        try {
          await mail(pool,{...digest(item.report,item.previous,analysis),recipientEmails:recipients});
          await finish(pool,'notify',approved.hash,'ok');
          result.email='ok';
        } catch { await finish(pool,'notify',approved.hash,'unknown') }
      }
    } catch { result.incomplete=true }
    res.json(result);
  }));
  app.get('/api/bthk/:key/export/:format',route(async(req,res)=>{
    const {key,format}=req.params;
    if(!['pdf','pptx'].includes(format))return res.sendStatus(404);
    const item=await period(key);
    if(!item)return res.sendStatus(404);
    if(busy>=2)return res.sendStatus(429);
    busy++;
    try {
      const mod=await exporter();
      const render=format==='pdf'?mod.bthkPdf:mod.bthkPptx;
      const content=await render(item.report,item.previous);
      res.attachment(`BTHK-${key}.${format}`).send(content);
    } finally {busy--}
  }));
  return {auto,check};
}
