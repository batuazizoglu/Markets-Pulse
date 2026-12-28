import {createMobileSnapshotStore} from './mobile-snapshots.js';
import {readCloudCatalog} from './catalog-cloud.js';
import { ENGINE_VERSION, evaluateComparableProducts, parseKktAllowances } from './comparable-engine.js';
import {withOfficialSourceTransport,transientSourceError} from './official-source-transport.js';
import * as cheerio from 'cheerio';

export const KKTCELL_SOURCES = [
  { slug:'kktcell-faturasiz', type:'prepaid', name:'KKTCELL Faturasız', url:'https://www.kktcell.com/faturasiz' },
  { slug:'kktcell-faturali', type:'postpaid', name:'KKTCELL Faturalı', url:'https://www.kktcell.com/faturali' },
  { slug:'kktcell-gnc', type:'postpaid', name:'KKTCELL GNÇ', url:'https://www.kktcell.com/gnc' },
  { slug:'kktcell-platinum', type:'postpaid', name:'KKTCELL Platinum', url:'https://www.kktcell.com/platinum' }
];

export const BENCHMARK_SEGMENTS = ['Genel','Asker','Öğrenci / Genç','Turist','Premium / Platinum'];

const officialHosts=new Set(['www.kktcell.com','kktcell.com']);
const CACHE_MS = 15 * 60 * 1000;

function cleanNumber(v){
  if(v==null) return null;
  const s=String(v).trim().replace(/\.(?=\d{3}(?:\D|$))/g,'').replace(',','.');
  const m=s.match(/\d+(?:\.\d+)?/);
  return m?Number(m[0]):null;
}
function normalizeText(v){return String(v||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim()}
function clamp(v,min,max){return Math.max(min,Math.min(max,v))}

function classifySegment(text){
  const t=String(text||'').toLocaleLowerCase('tr-TR');
  if(/turist|tourist|ercan|havaalan|airport|e[- ]?sim/.test(t)) return 'Turist';
  if(/asker|askerfone|askere özel/.test(t)) return 'Asker';
  if(/freezone|gnç|genç|öğrenci|student|young/.test(t)) return 'Öğrenci / Genç';
  if(/platinum|premium|vip|super red|\bred\b/.test(t)) return 'Premium / Platinum';
  return 'Genel';
}
function detectAcquisition(text){
  const t=String(text||'').toLocaleLowerCase('tr-TR');
  if(/mnp|numara taşı|numara taşi|taşıma|taşima|port in/.test(t)) return 'MNP';
  if(/yeni hat|hoş geldin|hos geldin|new line|new customer/.test(t)) return 'Yeni Hat';
  return 'Genel';
}
function detectChannel(text){
  const t=String(text||'').toLocaleLowerCase('tr-TR');
  if(/ercan|havaalan|airport/.test(t)) return 'Ercan';
  if(/dijital|digital|online|web|uygulama|app|e[- ]?sim/.test(t)) return 'Dijital';
  if(/mağaza|magaza|bayi|tim\b|store/.test(t)) return 'Mağaza';
  return 'Genel';
}

// Use the original relative product path as the stable saved match key.
function productCard(value,link,source){
  if(typeof value!=='string'||value.length>1200||/[<>\u0000-\u0008\u000e-\u001f]|\d{10}/.test(value)||
     typeof link!=='string'||link.length>300)return null;
  const href=link.replace(/^https:\/\/(?:www\.)?kktcell\.com(?=\/)/i,'');
  const path=href.match(/^\/paketler\/(faturali|faturasiz|gnc|platinum)\/[a-z0-9_-]+$/i);
  if(!path||source.slug!=='kktcell-'+path[1]||source.type!==(path[1]==='faturasiz'?'prepaid':'postpaid'))return null;
  const raw=normalizeText(value);
  const title=raw.match(/^(.{1,160}?)\s+(Faturalı|Faturasız)\s+/i);
  if(!title||title[2].toLocaleLowerCase('tr-TR')!==(source.type==='prepaid'?'faturasız':'faturalı'))return null;
  const name=title[0].trim();
  if(!/(?:\d\s*TL\b|ÜCRETSİZ)/i.test(raw.slice(name.length)))return null;
  return {name,raw,href};
}

export function extractProductCards(html,source){
  const $=cheerio.load(html);
  $('script,style,noscript,svg,del,s,.old-price').remove();
  const candidates=[];
  $('a[href]').each((_,el)=>{
    const anchor=$(el);
    if(anchor.find('.pk-card-price.active-price').length)anchor.find('.pk-card-price:not(.active-price)').remove();
    // Preserve boundaries when adjacent tags have no intervening whitespace.
    anchor.find('*').before(' ').after(' ');
    const raw=normalizeText(anchor.text());
    const card=productCard(raw,anchor.attr('href'),source);
    if(card)candidates.push(card);
  });
  return candidates;
}

function validity(body){
  const period=body.match(/TL\s*\/\s*(\d+)?\s*(GÜN|HAFTA|AY)\b/i);
  if(period){
    const count=Number(period[1]||1);
    // 'TL/6 AY' describes a price commitment on monthly postpaid cards.
    return /AY/i.test(period[2])?30:count*(/HAFTA/i.test(period[2])?7:1);
  }
  if(/HAFTALIK/i.test(body))return 7;
  if(/AYLIK|KONTRATLI ABONELİK/i.test(body))return 30;
  return null;
}

export function parseCatalog(html,source){
  return parseCatalogCards(extractProductCards(html,source),source);
}

export function parseCatalogCards(cards,source){
  if(!Array.isArray(cards)||cards.length>250)throw new Error('Invalid KKTCELL card list');
  const rows=new Map();
  for(const input of cards){
    const card=productCard(input?.raw,input?.href,source);
    if(!card||card.name!==input.name||Object.keys(input).length!==3)throw new Error('Invalid KKTCELL product card');
    const {name,raw,href}=card;
    const existing=rows.get(href);
    if(existing){
      if(existing.raw_text!==raw)throw new Error('Conflicting KKTCELL product cards');
      continue;
    }
    const body=raw.slice(name.length);
    const prices=[...body.matchAll(/(?:^|\s)(\d+(?:\.\d{3})*(?:,\d{1,2})?)\s*TL\b/ig)];
    if(prices.length>1||(!prices.length&&!/ÜCRETSİZ/i.test(body)))throw new Error('Invalid KKTCELL product price');
    const price=cleanNumber(prices[0]?.[1]);
    if(price!==null&&!Number.isSafeInteger(Math.round(price*100)))throw new Error('Invalid KKTCELL product price');
    const {core,bonus}=parseKktAllowances(body);
    const mins=cleanNumber(body.match(/(\d[\d.]*)\s*(?:DK|MIN)\b/i)?.[1]);
    const sms=cleanNumber(body.match(/(\d[\d.]*)\s*SMS\b/i)?.[1]);
    const lowName=name.toLocaleLowerCase('tr-TR');
    const isAddon=/\bek\b|\b100\s*sms\b|\b1\.000\s*sms\b|\b10\.000\s*sms\b|tek numara|aşım|devir|favorim|türkiye \d+\s*dk|tv\+|dakika faturasız|platinum'a ek|gnç ek|gnc ek/i.test(lowName);
    const isClosed=/abone alımına kapalı|sonlanmıştır|sona ermiştir|kullanıma kapalı/.test(raw.toLocaleLowerCase('tr-TR'));
    rows.set(href,{provider:'KKTCELL',source_slug:source.slug,source_name:source.name,source_url:source.url,type:source.type,name,
      data_gb:core||null,bonus_data_gb:bonus,effective_data_gb:core+bonus,local_tr_minutes:mins,
      international_minutes:null,sms,validity_days:validity(body),price_try:price,segment:classifySegment(raw),
      acquisition:detectAcquisition(raw),channel:detectChannel(raw),is_core:price>0&&core>0&&!isAddon&&!isClosed,
      is_closed:isClosed,raw_text:raw,product_url:href});
  }
  return [...rows.values()];
}

// Only use a verified equivalent HTTPS page. Redirects cannot change the
// catalogue, carry credentials, or send a request to a third party.
async function readMobilePage(source,dispatcher,url){
  const signal=AbortSignal.timeout(12000);
  const primary=new URL(source.url);
  for(let i=0;i<3;i++){
    const res=await fetch(url,{headers:{
      'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/152 Safari/537.36',
      'accept':'text/html,application/xhtml+xml','accept-language':'tr-TR,tr;q=0.9'
    },redirect:'manual',signal,dispatcher});
    if(!res.ok){
      await res.body?.cancel();
      if(![301,302,303,307,308].includes(res.status)||!res.headers.get('location'))throw new Error('HTTP '+res.status);
      const next=new URL(res.headers.get('location'),url);
      if(next.protocol!=='https:'||!officialHosts.has(next.hostname)||next.port||next.username||next.password||
         next.pathname.replace(/\/$/,'')!==primary.pathname||next.search)throw new Error('Katalog yönlendirmesi doğrulanamadı');
      url=next.href;
      continue;
    }
    const html=await res.text();
    if(html.length>8_000_000)throw new Error('Katalog boyutu doğrulanamadı');
    return {rows:parseCatalog(html,source),http_status:res.status,meta:{transport:'direct'}};
  }
  throw new Error('Katalog yönlendirme sınırı aşıldı');
}

async function collectMobile(source,backup){
  const fallback_urls=[source.url.replace('://www.', '://')];
  try{
    return await withOfficialSourceTransport({...source,fallback_urls},officialHosts,
      (dispatcher,url)=>readMobilePage(source,dispatcher,url));
  }catch(error){
    const code=transientSourceError(error);
    if(!code||!backup)throw error;
    const evidence=await backup(source);
    if(!evidence||evidence.url!==source.url||!evidence.observed_at)throw error;
    return {rows:parseCatalog(evidence.html,source),http_status:null,
      meta:{transport:'apify',direct_error:code,observed_at:evidence.observed_at}};
  }
}

const HOUR=3600000;
function recent(value,now,limit){
  const at=value instanceof Date?value.getTime():typeof value==='string'?Date.parse(value):NaN;
  return at<=now&&now-at<limit;
}
function restoreSnapshot(snapshot,source,now){
  if(!recent(snapshot?.observed_at,now,24*HOUR)||!snapshot.core_count||
    snapshot.cards?.length!==snapshot.parsed_count)return null;
  try{
    const rows=parseCatalogCards(snapshot.cards,source);
    if(rows.length!==snapshot.parsed_count||rows.filter(r=>r.is_core).length!==snapshot.core_count)return null;
    return {...snapshot,observed_at:new Date(snapshot.observed_at).toISOString(),rows};
  }catch{return null}
}

// Share one in-flight request. Retained evidence is presentation-only: never
// append it to rows used by the matcher, history, alerts or daily reports.
export function createMobileCatalog({backup,store,now=Date.now}={}){
  let cache,pending;
  const memory=new Map();
  async function previous(source,check={}){
    const local=restoreSnapshot(memory.get(source.slug),source,now());
    if(store){
      try{
        const record=await store.read(source.slug);
        const saved=restoreSnapshot(record,source,now());
        if(!saved&&recent(record?.observed_at,now(),24*HOUR))check.invalidAt=record.observed_at;
        if(saved&&(!local||saved.observed_at>local.observed_at))return saved;
      }catch{console.warn('[mobile-snapshot] read failed',source.slug)}
    }
    return local;
  }
  async function load(){
    const results=await Promise.all(KKTCELL_SOURCES.map(async source=>{
      const started=now();
      const check={};
      let prior=await previous(source,check);
      try{
        const {rows,http_status,meta}=await collectMobile(source,backup);
        const observed_at=meta.observed_at??new Date(now()).toISOString();
        if(!recent(observed_at,now(),HOUR))throw new Error('Katalog gözlem zamanı geçersiz');
        if(prior&&!recent(prior.observed_at,now(),24*HOUR))prior=null;
        const core=rows.filter(x=>x.is_core).length;
        if(!core)throw new Error('Katalogda geçerli ana tarife bulunamadı');
        if(prior&&Date.parse(observed_at)<Date.parse(prior.observed_at))throw new Error('Katalog gözlemi eski');
        if(prior&&(core<prior.core_count/2||rows.length<prior.parsed_count/2))
          throw new Error('Katalogdaki tarife sayısı yarıdan fazla düştü');
        const snapshot={observed_at,parsed_count:rows.length,core_count:core,
          cards:rows.map(({name,raw_text:raw,product_url:href})=>({name,raw,href}))};
        if(store&&observed_at!==prior?.observed_at){
          let saved;
          try{saved=await store.save(source.slug,snapshot,check.invalidAt)}
          catch{console.warn('[mobile-snapshot] write failed',source.slug)}
          if(saved===false){
            prior=await previous(source);
            throw new Error('Katalog gözlemi güncel kayıtla uyuşmuyor');
          }
        }
        memory.set(source.slug,snapshot);
        return {rows,status:{...source,...meta,observed_at,ok:true,http_status,response_ms:now()-started,
          parsed_count:rows.length,core_count:core}};
      }catch(error){
        const status={...source,ok:false,response_ms:now()-started,
          error:transientSourceError(error)||error.message,parsed_count:0,core_count:0};
        return {rows:[],status,prior};
      }
    }));
    const at=now(),retained_rows=[];
    for(const result of results){
      const {status}=result;
      let prior=result.prior;
      // Another source can take long enough for a cached cloud page to expire.
      if(status.ok&&!recent(status.observed_at,at,HOUR)){
        prior=restoreSnapshot(memory.get(status.slug),status,at);
        result.rows=[];
        Object.assign(status,{ok:false,error:'Katalog gözlem süresi doldu',parsed_count:0,core_count:0});
        delete status.observed_at;
      }
      if(prior&&recent(prior.observed_at,at,24*HOUR)){
        const {observed_at,parsed_count,core_count}=prior;
        Object.assign(status,{transport:'retained',stale:true,observed_at,parsed_count,core_count});
        retained_rows.push(...prior.rows.map(row=>({...row,stale:true,observed_at})));
      }
    }
    const sources=results.map(x=>x.status);
    const rows=results.flatMap(x=>x.rows);
    const error=sources.some(x=>!x.ok)?'One or more KKTCELL sources failed':null;
    cache={at,rows,retained_rows,sources,error};
    return cache;
  }
  return async function read(force=false){
    if(pending)return pending;
    const at=now();
    if(!force&&cache&&at>=cache.at&&at-cache.at<(cache.error?60000:CACHE_MS)&&
       cache.sources.every(s=>!s.observed_at||recent(s.observed_at,at,s.stale?24*HOUR:HOUR)))return cache;
    pending=load().finally(()=>{pending=null});
    return pending;
  };
}

export let getKktcellCatalog=createMobileCatalog({backup:readCloudCatalog});
export function configureMobileSnapshots(pool){
  getKktcellCatalog=createMobileCatalog({backup:readCloudCatalog,store:createMobileSnapshotStore(pool)});
}

function pctGap(ours,theirs){if(ours==null||theirs==null||Number(theirs)===0)return null;return((Number(ours)-Number(theirs))/Number(theirs))*100}
function competitivePositionScore(rows,segment){
  if(!rows.length){
    return {segment,score:null,level:'VERİ YETERSİZ',confidence:'DÜŞÜK',match_count:0,positions:{},avg_value_gap_pct:null,avg_match_score:null,rationale:'Bu segmentte karşılaştırılabilir Telsim ↔ KKTCELL SKU eşleşmesi yok.'};
  }
  const positions=rows.reduce((a,m)=>(a[m.position]=(a[m.position]||0)+1,a),{});
  const ours=positions.KKTCELL_ADVANTAGE||0,theirs=positions.TELSIM_ADVANTAGE||0;
  const netPosition=(ours-theirs)/rows.length;
  const relativeValue=[];
  for(const m of rows){
    const tv=Number(m.telsim?.gb_per_100tl),kv=Number(m.kktcell?.gb_per_100tl);
    if(tv>0&&Number.isFinite(kv)) relativeValue.push(clamp(((kv-tv)/tv)*100,-60,60));
  }
  const avgValuePct=relativeValue.length?relativeValue.reduce((s,v)=>s+v,0)/relativeValue.length:0;
  const avgMatch=rows.reduce((s,m)=>s+(Number(m.match_score)||0),0)/rows.length;
  const positionComponent=netPosition*22;
  const valueComponent=(avgValuePct/60)*28;
  const score=Math.round(clamp(50+positionComponent+valueComponent,0,100));
  const level=score>=75?'GÜÇLÜ':score>=60?'AVANTAJLI':score>=45?'DENGELİ':score>=30?'BASKI ALTINDA':'KRİTİK';
  const confidence=rows.length>=5&&avgMatch>=85?'YÜKSEK':rows.length>=3&&avgMatch>=80?'ORTA':'DÜŞÜK';
  const parity=positions.PARITY||0;
  const gapText=`${avgValuePct>=0?'+':''}${avgValuePct.toFixed(1)}%`;
  const rationale=`${rows.length} eşleşme: ${ours} KKTCELL avantajı, ${theirs} Telsim avantajı, ${parity} parite. Ortalama relatif GB/100 TL farkı ${gapText}.`;
  return {segment,score,level,confidence,match_count:rows.length,positions,avg_value_gap_pct:Number(avgValuePct.toFixed(1)),avg_match_score:Number(avgMatch.toFixed(1)),rationale};
}

export function buildBenchmark(telsimRows,kktcellRows,overrides=[],{sources=[]}={}){
  const review=evaluateComparableProducts(telsimRows,kktcellRows,overrides);
  const matches=[],secondary_matches=[];
  const product=p=>({...p,data_gb:p.core_data_gb,effective_data_gb:p.core_data_gb+p.bonus_data_gb,
    gb_per_100tl:p.price_try>0?(p.core_data_gb+p.bonus_data_gb)/p.price_try*100:null});
  for(const row of review.rows){
    if(!['Primary','Secondary'].includes(row.effective_status)||!row.effective_match||row.override?.stale)continue;
    const t=product(row.telsim),k=product(row.effective_match),segment=t.segment;
    const priceGap=k.price_try-t.price_try,dataGap=k.effective_data_gb-t.effective_data_gb;
    const valueGap=k.gb_per_100tl!=null&&t.gb_per_100tl!=null?k.gb_per_100tl-t.gb_per_100tl:null;
    const position=valueGap==null?'UNKNOWN':valueGap>0.25?'KKTCELL_ADVANTAGE':valueGap<-.25?'TELSIM_ADVANTAGE':'PARITY';
    const match={match_score:row.effective_score,match_status:row.effective_status,match_origin:row.override?'admin':'engine',
      mutual_best:!row.override&&row.mutual_best,reasons:row.reasons,penalties:row.penalties,
      segment,type:t.type,acquisition:t.acquisition,channel:t.channel,position,telsim:t,kktcell:k,
      gaps:{price_try:priceGap,data_gb:dataGap,value_gb_per_100tl:valueGap,price_pct:pctGap(k.price_try,t.price_try),data_pct:pctGap(k.effective_data_gb,t.effective_data_gb)},
      recommendation:recommend(position,{priceGap,dataGap,segment})};
    (row.effective_status==='Primary'?matches:secondary_matches).push(match);
  }
  const rank={TELSIM_ADVANTAGE:0,PARITY:1,KKTCELL_ADVANTAGE:2,UNKNOWN:3};
  for(const rows of [matches,secondary_matches])rows.sort((a,b)=>rank[a.position]-rank[b.position]||b.match_score-a.match_score);
  const segments=[...new Set([...BENCHMARK_SEGMENTS,...review.rows.map(x=>x.telsim.segment)])];
  const scored=(rows,segment)=>{
    const result={...competitivePositionScore(rows,segment),engine_version:ENGINE_VERSION};
    if(rows.length)return result;
    const coverage=segment==='Toplam'?{
      telsim_core:review.catalog.telsim_core,kktcell_core:review.catalog.kktcell_core,
      statuses:review.effective_counts,stale_overrides:review.rows.filter(x=>x.override?.stale).length,
      rejected_overrides:review.rows.filter(x=>x.override?.decision==='reject').length,billing_types:['prepaid','postpaid']
    }:(review.segment_coverage[segment]||{telsim_core:0,kktcell_core:0,statuses:{},billing_types:[]});
    const prefix=`${coverage.telsim_core} Telsim / ${coverage.kktcell_core} KKTCELL ana tarifesi. `;
    const relevantSources=sources.filter(s=>
      segment==='Premium / Platinum'?['kktcell-platinum','kktcell-faturali'].includes(s.slug):
      segment==='Öğrenci / Genç'?['kktcell-gnc','kktcell-faturali'].includes(s.slug):
      !coverage.billing_types.length||coverage.billing_types.includes(s.type));
    const failed=relevantSources.filter(s=>!s.ok);
    let level,reason,code;
    if(failed.length){level='KAYNAK ERİŞİM SORUNU';code='source_error';reason='İlgili katalog kaynağına erişilemedi: '+failed.map(s=>s.name||s.slug).join(', ')+'.';}
    else if(!coverage.telsim_core){level='RAKİP TARİFESİ YOK';code='no_competitor';reason='İzlenen Telsim kataloğunda karşılaştırma koşullarını sağlayan ana tarife bulunamadı.';}
    else if(!coverage.kktcell_core){level='KARŞILIK BULUNAMADI';code='no_peer';reason='İzlenen KKTCELL kataloğunda aynı segmente uygun ana tarife bulunamadı; bu paketler rakip takibinde izlenmeye devam ediyor.';}
    else if(coverage.stale_overrides){level='KARAR GÜNCELLENMELİ';code='stale_override';reason=coverage.stale_overrides+' yönetici eşleşmesinin seçili ürünü artık uygun değil; yeniden inceleme gerekiyor.';}
    else if(coverage.statuses.Secondary){level='PRIMARY EŞLEŞME YOK';code='secondary_only';reason=coverage.statuses.Secondary+' Secondary alternatif var; skora katılan Primary eşleşme yok.';}
    else if(coverage.statuses.Review){level='EŞLEŞME İNCELENMELİ';code='review_required';reason=coverage.statuses.Review+' aday inceleme bekliyor; skora katılan Primary eşleşme yok.';}
    else {level='UYGUN EŞLEŞME YOK';code='no_approved_match';reason='Ürünler mevcut, fakat karşılaştırma kuralları veya kayıtlı yönetici kararları sonucunda Primary eşleşme oluşmadı.'+(coverage.rejected_overrides?' '+coverage.rejected_overrides+' eşleşme yönetici tarafından reddedilmiş.':'');}
    return {...result,level,availability:code,coverage,rationale:prefix+reason};
  };
  const counts=matches.reduce((a,m)=>(a[m.position]=(a[m.position]||0)+1,a),{});
  const segment_scores=segments.map(segment=>scored(matches.filter(m=>m.segment===segment),segment));
  const overall_score=scored(matches,'Toplam');
  const segment_summary=segment_scores.map(s=>({segment:s.segment,total:s.match_count,positions:s.positions,score:s.score,level:s.level,confidence:s.confidence}));
  return {generated_at:review.generated_at,engine_version:ENGINE_VERSION,mode:'live',
    methodology:'Comparable Product Engine v2.4 • ürün ailesi + uygunluk + karşılıklı en iyi eşleşme',
    score_methodology:'Skor ve avantaj adetleri yalnız Primary eşleşmelerden hesaplanır. Secondary alternatifleri skor dışındadır; Review, Reject ve geçersiz yönetici kararları karşılaştırmaya alınmaz. 50 nötr baz + net avantaj oranı (±22) + relatif GB/100 TL farkı (±28, ±60% sınır).',
    history_note:'Motor geçişinden önceki skorlar saklanır; yeni motorla birleştirilmez. Dönem değişimi için aynı motorun tarihçesi birikir.',
    segments,counts,total_matches:matches.length,overall_score,segment_scores,segment_summary,matches,secondary_matches,
    matching:{engine_counts:review.engine_counts,effective_counts:review.effective_counts,override_count:review.override_count,
      stale_overrides:review.rows.filter(x=>x.override?.stale).map(x=>({telsim_product_id:x.telsim_product_id,telsim_name:x.telsim.name,
        kktcell_product_key:x.override.kktcell_product_key,reason:'Saved peer is absent or no longer eligible',
        candidates:x.candidates.slice(0,3).map(c=>({key:c.product.key,name:c.product.name,score:c.score}))})),
      stale_override_count:review.rows.filter(x=>x.override?.stale).length,catalog:review.catalog,segment_coverage:review.segment_coverage}};
}

function recommend(position,x){
  if(position==='KKTCELL_ADVANTAGE')return 'Avantajı koru; fiyat indiriminden kaçın, değer üstünlüğünü dijital iletişim ve CRM ile görünür kıl.';
  if(position==='PARITY')return 'Fiyat savaşı yerine kanal bonusu, ek data veya servis faydası ile fark yarat.';
  if(position==='TELSIM_ADVANTAGE'){
    if(x.segment==='Turist')return 'Turist teklifinde fiyat yerine data, süre veya Ercan/dijital bonus senaryosunu test et.';
    if(x.segment==='Asker')return 'Asker segmentinde aktivasyon kolaylığı ve hedefli fayda farkını güçlendir; genel fiyat indirimi yapma.';
    if(x.segment==='Öğrenci / Genç')return 'Öğrenci/genç segmentinde sosyal medya, dijital bonus ve kampüs edinim teklifini test et.';
    if(x.segment==='Premium / Platinum')return 'Premium farkını yalnız GB ile değil roaming, servis ve ayrıcalık değeriyle güçlendir.';
    if(x.dataGap<0&&x.priceGap>=0)return 'Aynı/yüksek fiyata daha düşük data riski var; hedefli ek GB veya dijital bonus değerlendir.';
    if(x.priceGap>0)return 'KKTCELL fiyat primi var; premium gerekçeyi güçlendir veya yalnız riskli kitleye kişiselleştirilmiş teklif test et.';
    return 'En yakın SKU için fayda/marj simülasyonu yap; genel fiyat indirimi yerine hedefli cevap tasarla.';
  }
  return 'Manuel ürün eşleştirmesi kontrolü gerekli.';
}

export function warmKktcellCatalog(){
  getKktcellCatalog(true).then(c=>console.log('[kktcell-catalog]',JSON.stringify({total:c.rows.length,core:c.rows.filter(x=>x.is_core).length,segments:BENCHMARK_SEGMENTS.map(segment=>({segment,count:c.rows.filter(x=>x.is_core&&x.segment===segment).length})),sources:c.sources.map(s=>({slug:s.slug,ok:s.ok,transport:s.transport,observed_at:s.observed_at,http_status:s.http_status,parsed_count:s.parsed_count,core_count:s.core_count,response_ms:s.response_ms,error:s.error||null}))}))).catch(e=>console.error('[kktcell-catalog]',e?.message||String(e)));
}
