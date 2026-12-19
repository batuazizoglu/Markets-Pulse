import {randomBytes} from 'node:crypto';
import {requireUserMutationOrigin,withAdminUserTransaction} from './admin-users.js';
import {requireOperationalAdmin} from './operational-access.js';
import {checkedSource,renderRelease,RELEASE_KEY} from './release-email.js';
import {productionScope,releaseStatus,ZONE} from './release-report.js';

const path='/api/reports/releases/market-share';
function fail(status,message){throw Object.assign(new Error(message),{status})}
const route=fn=>async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{await fn(req,res)}
  catch(e){
    const publicError=[400,403,409,422].includes(e.status);
    res.status(publicError?e.status:503).json({error:publicError?e.message:'Rapor işlemi tamamlanamadı.'});
  }
};

export function registerReleaseRoutes(app,pool,{configured,scope=productionScope()}){
  // Registered AFTER the application session/password check. No read can send.
  app.get(path+'/available',route(async(req,res)=>{
    const {rows}=await pool.query('SELECT 1 FROM release_reports WHERE report_key=$1',[RELEASE_KEY]);
    res.json({available:rows.length===1});
  }));
  app.get(path,route(async(req,res)=>{
    const {rows}=await pool.query('SELECT source_eml FROM release_reports WHERE report_key=$1',[RELEASE_KEY]);
    if(!rows.length)return res.status(404).end();
    res.set('Content-Security-Policy',"default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.type('html').send(renderRelease(rows[0].source_eml).htmlContent);
  }));
  app.get(path+'/status',requireOperationalAdmin,route(async(req,res)=>{
    const enabled=!!scope&&configured();
    const status=await releaseStatus(pool,{scope,configured:enabled});
    res.json({...status,can_schedule:enabled&&status.status==='ready'&&status.total>0});
  }));

  const adminPost=(name,fn)=>app.post(path+'/'+name,requireOperationalAdmin,requireUserMutationOrigin,route(async(req,res)=>{
    const result=await withAdminUserTransaction(pool,req,(db,actor)=>fn(db,actor,req.body));
    res.json(result);
  }));
  adminPost('publish',async(db,actor,body)=>{
    const source=checkedSource(body?.source);
    renderRelease(source);
    const result=await db.query('INSERT INTO release_reports(report_key,source_eml,media_id,created_by) VALUES($1,$2,$3,$4) ON CONFLICT(report_key) DO NOTHING RETURNING report_key',
      [RELEASE_KEY,source,randomBytes(24).toString('hex'),actor.id]);
    if(!result.rows.length)fail(409,'Bu rehber zaten yayımlandı.');
    return {published:true};
  });
  adminPost('schedule',async(db,actor,body)=>{
    if(!scope||!configured())fail(409,'Üretim e-posta bağlantısı hazır değil.');
    if(body?.audience!=='active-users'||!/^\d{4}-\d{2}-\d{2}$/.test(body?.date||''))fail(400,'Gönderim günü ve alıcı grubu gerekli.');
    const {rows:[report]}=await db.query('SELECT source_eml,scheduled_at,started_at FROM release_reports WHERE report_key=$1 FOR UPDATE',[RELEASE_KEY]);
    if(!report||report.scheduled_at||report.started_at)fail(409,'Rehber henüz hazır değil veya daha önce planlandı.');
    checkedSource(report.source_eml);
    const status=await releaseStatus(db,{scope,configured:true});
    if(!status.total||body.count!==status.total)fail(409,'Alıcı sayısı değişti. Listeyi yenileyin.');
    const {rows}=await db.query(
      "UPDATE release_reports SET scheduled_at=($2::date+TIME '12:00') AT TIME ZONE $3, scheduled_by=$4, scope=$5 WHERE report_key=$1 AND ($2::date+TIME '12:00') AT TIME ZONE $3 > clock_timestamp() RETURNING scheduled_at",
      [RELEASE_KEY,body.date,ZONE,actor.id,scope]);
    if(!rows.length)fail(400,'KKTC saatiyle gelecekteki bir öğleni seçin.');
    return {scheduled_at:rows[0].scheduled_at,timezone:ZONE};
  });
  adminPost('cancel',async(db,actor,body)=>{
    const result=await db.query('UPDATE release_reports SET scheduled_at=NULL,scheduled_by=NULL,scope=NULL WHERE report_key=$1 AND started_at IS NULL AND scheduled_at>clock_timestamp() AND scheduled_at=$2 AND scope=$3 RETURNING report_key',[RELEASE_KEY,body?.scheduled_at,scope]);
    if(!result.rows.length)fail(409,'Gönderim başlamış veya plan değişmiş.');
    return {cancelled:true};
  });
}
