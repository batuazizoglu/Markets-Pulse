import {loadCompetitiveChanges} from './competitive-changes.js';
import {loadHomeInternetChanges} from './home-internet.js';

const timeZone='Asia/Famagusta';
const dateFormat=new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
const offsetFormat=new Intl.DateTimeFormat('en',{timeZone,timeZoneName:'longOffset'});
const channels=['GSM','Numara taşıma','Ev İnterneti','Superbox / Red Box','Reklam'];
const readLimit=250, displayLimit=20;
const clean=(v,n=120)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,n):'';

// Local quarter starts never fall on a Famagusta clock change. Resolve both
// boundaries separately as the winter and summer UTC offsets differ.
function period(report){
  const key=report?.key??`${report?.year}-${report?.id}`;
  if(typeof key!=='string'||!/^20\d{2}-Q[1-4]$/.test(key))throw new Error('BTHK_INVALID_PERIOD');
  const year=Number(key.slice(0,4)),month=(Number(key.at(-1))-1)*3;
  const quarterStart=m=>{
    const day=new Date(Date.UTC(year,m,1));
    const offset=offsetFormat.formatToParts(day).find(p=>p.type==='timeZoneName').value.slice(3);
    return new Date(day.toISOString().slice(0,10)+'T00:00:00'+offset).toISOString();
  };
  return {key,start:quarterStart(month),end:quarterStart(month+3)};
}

function isPortOffer(row){
  const text=[row.product_name,row.source_name,...(Array.isArray(row.extras_json)?row.extras_json:[])]
    .map(value=>clean(value)).filter(value=>value!=='Numara Taşıma Teklifleri')
    .join(' ').toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu,'').replace(/ı/g,'i');
  return /\b(?:mnp|mnt)\b|\bnumara\w*\s+tasi/.test(text);
}

function changeDetail(row){
  if(row.change_type==='added')return 'Yeni paket gözlendi';
  if(row.change_type==='removed')return 'Paket listeden çıktı';
  const field=clean(row.field_name,55)||'Paket içeriği';
  const unit=/fiyat|ücret/i.test(field)&&!/durum/i.test(field)?' TL':/data|kota/i.test(field)?' GB':/hız/i.test(field)?' Mbps':'';
  // Raw terms and snapshots can contain page text or internal metadata.
  if(!unit||![row.old_value,row.new_value].every(v=>/^\d+(?:\.\d+)?$/.test(String(v))))return `${field} değişti`;
  const format=v=>Number(v).toLocaleString('tr-TR',{maximumFractionDigits:2})+unit;
  return `${field} ${format(row.old_value)} → ${format(row.new_value)}`;
}

function packageEvents(rows,mobile){
  const events=new Map();
  for(const row of rows){
    const product=mobile?row.product_id:row.product_key;
    const group=product&&row.scan_id?`${row.scan_id}:${product}`:`change-${row.id}`;
    if(!events.has(group)){
      const type=mobile?(isPortOffer(row)?channels[1]:channels[0]):row.product_family==='fwa'?channels[3]:channels[2];
      const brand=mobile?'Telsim':clean(row.provider,50);
      events.set(group,{day:dateFormat.format(new Date(row.detected_at)),type,
        title:[brand,clean(row.product_name)||'Paket'].filter(Boolean).join(' · '),details:new Set()});
    }
    events.get(group).details.add(changeDetail(row));
  }
  return [...events.values()].map(({details,...event})=>({...event,detail:clean([...details].join(' · '),280)}));
}

async function adEvents(pool,start,end){
  // Historical observations, never today's ad status. Reprocessing or
  // recategorizing a published creative is not a new advertising event.
  const {rows}=await pool.query(`SELECT v.observed_at,v.event_type,
    v.analysis_json->>'brand' brand,v.analysis_json->>'title' title,
    v.analysis_json->>'category' category,v.analysis_json->>'page_id' page_id,v.analysis_json->>'ad_id' ad_id
    FROM ad_visual_versions v
    WHERE v.observed_at >= $1::timestamptz AND v.observed_at < $2::timestamptz
      AND v.event_type IN ('first_seen','changed') AND v.analysis_json->>'ad_status'='active'
      AND v.analysis_json->>'page_id'<>'391015854865659'
      AND NOT EXISTS (SELECT 1 FROM ad_scan_source_policy p WHERE NOT p.scan_enabled
        AND (p.page_id=v.analysis_json->>'page_id' OR p.brand=v.analysis_json->>'brand'))
    ORDER BY v.observed_at DESC,v.id DESC LIMIT $3`,[start,end,readLimit+1]);
  const events=new Map();
  for(const row of rows.slice(0,readLimit)){
    const day=dateFormat.format(new Date(row.observed_at));
    const key=`${day}:${row.page_id}:${row.ad_id}`;
    if(events.has(key))continue;
    const kind=row.event_type==='first_seen'?'İlk reklam gözlemi':'Reklam içeriği değişti';
    events.set(key,{day,type:channels[4],title:[clean(row.brand,50),clean(row.title)].filter(Boolean).join(' · '),
      detail:row.category==='mnp'?`${kind} · Numara taşıma`:kind});
  }
  return {events:[...events.values()],capped:rows.length>readLimit};
}

export async function bthkContext(pool,report){
  const {start,end}=period(report);
  const results=await Promise.allSettled([
    loadCompetitiveChanges(pool,{start,end,limit:readLimit}).then(rows=>({events:packageEvents(rows,true),capped:rows.length===readLimit})),
    (async()=>{
      let capped=false;
      const rows=await loadHomeInternetChanges(pool,{start,end,limit:readLimit,onLimit:()=>{capped=true}});
      return {events:packageEvents(rows,false),capped};
    })(),
    adEvents(pool,start,end)
  ]);
  const groups=[channels.slice(0,2),channels.slice(2,4),channels.slice(4)];
  const counts=Object.fromEntries(channels.map(type=>[type,null]));
  const events=[],notes=[];
  let truncated=false;
  for(const [i,result] of results.entries()){
    const labels=groups[i];
    if(result.status==='rejected'){
      notes.push(`${labels.join(' ve ')} geçmişine erişilemedi.`);
      continue;
    }
    if(result.value.capped){
      truncated=true;
      notes.push(`${labels.join(' ve ')} için en son ${readLimit} kayıttan hesaplandı.`);
    }
    for(const type of labels){
      const entries=result.value.events.filter(e=>e.type===type);
      counts[type]=entries.length;
      events.push(...entries.slice(0,displayLimit));
    }
  }
  if(Object.values(counts).some(n=>n>displayLimit)){
    truncated=true;
    notes.push(`Her başlıkta en son ${displayLimit} gözlem gösterilir.`);
  }
  notes.push('Tarihler Markets Pulse gözlemleridir. Kayıt bulunmaması, o dönemde hareket olmadığını göstermez. Aynı dönemdeki olaylar neden-sonuç ilişkisi kurmak için yeterli değildir.');
  if(counts.Reklam)notes.push('Reklamlar gözlem tarihinde aktifti. Aynı gün görülen aynı reklamın farklı görselleri birlikte sayıldı.');
  const partial=truncated||results.some(r=>r.status==='rejected'||!r.value.events.length);
  return {events:events.sort((a,b)=>b.day.localeCompare(a.day)),counts,partial,truncated,notes,coverage:'observations_only'};
}

const lines=['strengths','risks','actions','priorities'];
const schema={type:'object',additionalProperties:false,required:['summary',...lines],properties:{
  summary:{type:'string'},...Object.fromEntries(lines.map(k=>[k,{type:'array',items:{type:'string'},maxItems:3}]))
}};
const number=n=>Number.isFinite(n)&&n>=0?n:null;
function aggregates(report){
  const result={period:period(report).key};
  for(const k of ['active','registered','arpu','prepaidLoss','postpaidLoss']){
    const pair=[number(report[k]?.[0]),number(report[k]?.[1])];
    result[k]={KKTCELL:pair[0],Telsim:pair[1]};
    if(['active','registered'].includes(k)&&pair.every(v=>v!=null)&&pair[0]+pair[1]>0){
      result[k].KKTCELLSharePct=Number((100*pair[0]/(pair[0]+pair[1])).toFixed(4));
    }
  }
  for(const k of ['ports','mobileSales','ispSales'])result[k]=number(report[k]);
  for(const k of ['subscribers','revenue']){
    result[k+'SharePct']=Object.fromEntries(['Netonline','Lifecell','Vodafone','KKTCELL'].map(name=>[name,number(report[k]?.[name])]));
  }
  return result;
}

export async function bthkAnalysis(report,previous,context,{env=process.env,fetcher=fetch}={}){
  const key=env.OPENAI_API_KEY?.trim();
  if(!key)throw new Error('BTHK_AI_NOT_CONFIGURED');
  // No PDF text, scraped content, free-form commentary, ad IDs or user data.
  const input={
    current:aggregates(report),
    previous:previous&&period(previous).end===period(report).start?aggregates(previous):null,
    observedEvents:Object.fromEntries(channels.map(k=>[k,number(context?.counts?.[k])])),
    partial:context?.partial!==false,truncated:context?.truncated===true
  };
  const instructions=[
    'KKTC dijital kanallar yönetimi için Türkçe, kısa ve somut bir BTHK çeyrek değerlendirmesi yaz.',
    'Yalnız sağlanan sayıları kullan. null bilinmiyor. Hat sayısı tekil müşteri değildir. Aktif ve kayıtlı hatları, Lifecell ve KKTCELL paylarını birleştirme.',
    'Abone ve gelir payları İSS içindir. Mobil ARPU aylık TL, kayıp oranları yüzdedir. ports toplam taşıma işlemidir, operatörün net kazanımı değildir.',
    'Markets Pulse olay sayıları yalnızca gözlemlerdir, tüm çeyreğin kapsamı bilinmez. Nedensellik kurma. İstatistikleri önceki çeyrek varsa karşılaştır, yüzde puan kullan.',
    'Özet, güçlü yönler, rakip avantajları dahil riskler, uygulanabilir dijital kanal adımları ve gelecek çeyrek önceliklerini ayır. Her listede en çok üç kısa madde ver.',
    'Kanıt yetersizse açıkça belirt. Tahmin, kesin sonuç, URL, kod ve işaretleme ekleme.'
  ].join(' ');
  let response,raw;
  try{
    response=await fetcher('https://api.openai.com/v1/responses',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
      body:JSON.stringify({model:env.BTHK_ANALYSIS_MODEL||'gpt-4.1-mini',store:false,max_output_tokens:1600,
        instructions,input:JSON.stringify(input),text:{format:{type:'json_schema',name:'bthk_quarter',strict:true,schema}}})
    });
    if(response.ok)raw=await response.text();
  }catch{throw new Error('BTHK_AI_CONNECTION_ERROR')}
  if(!response.ok){
    if([401,403].includes(response.status))throw new Error('BTHK_AI_AUTH_ERROR');
    throw new Error(response.status===429?'BTHK_AI_RATE_LIMIT':'BTHK_AI_UNAVAILABLE');
  }
  try{
    if(raw.length>100000)throw new Error();
    const data=JSON.parse(raw);
    const content=data.output.flatMap(o=>o.content||[]);
    if(data.status!=='completed'||content.some(c=>c.type==='refusal'))throw new Error();
    const result=JSON.parse(content.filter(c=>c.type==='output_text').map(c=>c.text).join(''));
    const line=(s,max)=>{
      if(typeof s!=='string'||!s.trim()||s.length>max||/[<>]|https?:\/\//i.test(s))throw new Error();
      return clean(s,max);
    };
    const output={summary:line(result.summary,800)};
    for(const k of lines){
      if(!Array.isArray(result[k])||result[k].length>3)throw new Error();
      output[k]=result[k].map(s=>line(s,400));
    }
    return output;
  }catch{throw new Error('BTHK_AI_INVALID_RESPONSE')}
}
