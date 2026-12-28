import {ENGINE_VERSION} from './comparable-engine.js';
import {KKTCELL_SOURCES} from './kktcell-benchmark.js';

const transient=new Set(['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','ETIMEDOUT','ECONNRESET',
  'EAI_AGAIN','TIMEOUT','HTTP 500','HTTP 502','HTTP 503','HTTP 504']);
const day=86400000;
function completeSources(benchmark){
  const sources=benchmark?.kktcell_sources;
  return benchmark?.engine_version===ENGINE_VERSION&&Array.isArray(sources)&&sources.length===KKTCELL_SOURCES.length&&
    KKTCELL_SOURCES.every(({slug})=>sources.some(s=>s?.slug===slug));
}
function outage(benchmark){
  if(!completeSources(benchmark))return false;
  const sources=benchmark.kktcell_sources;
  return sources.some(s=>s.ok===false)&&sources.every(s=>
    s.ok===true?!s.error&&!s.stale:s.ok===false&&transient.has(s.error));
}

// Do not keep reviewer information, live health flags or history metadata.
function displayFields(b){
  if(b?.engine_version!==ENGINE_VERSION||!Array.isArray(b.matches)||!b.matches.length||
     b.matches.length!==b.total_matches||!Array.isArray(b.secondary_matches)||
     !Array.isArray(b.segments)||!Array.isArray(b.segment_scores)||!Array.isArray(b.segment_summary)||
     !b.counts||!b.matching?.effective_counts||!Number.isFinite(b.overall_score?.score))return null;
  const {engine_version,matches,secondary_matches,segments,overall_score,segment_scores,segment_summary,counts,total_matches}=b;
  return {engine_version,matches,secondary_matches,segments,overall_score,segment_scores,segment_summary,counts,total_matches,
    matching:{effective_counts:b.matching.effective_counts}};
}

// Historical presentation only. The caller saves after the history transaction
// commits, and keeps any returned snapshot separate from the live benchmark.
export function createBenchmarkSnapshotStore(pool){
  let ready;
  function ensureSchema(){
    return ready??=pool.query(`
      CREATE TABLE IF NOT EXISTS benchmark_display_snapshot (
        singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
        observed_at TIMESTAMPTZ NOT NULL,
        payload JSONB NOT NULL CHECK (octet_length(payload::text)<=2097152)
      )`).catch(e=>{ready=undefined;throw e});
  }
  return {
    async save(benchmark){
      if(!completeSources(benchmark)||benchmark.kktcell_error||benchmark.history_capture?.persisted===false)return false;
      const now=Date.now();
      const times=benchmark.kktcell_sources.map(s=>Date.parse(s.observed_at));
      if(benchmark.kktcell_sources.some((s,i)=>s.ok!==true||s.stale||s.error||s.transport==='retained'||
          !Number.isInteger(s.parsed_count)||!Number.isInteger(s.core_count)||s.core_count<1||s.core_count>s.parsed_count||
          !(times[i]<=now&&times[i]>now-day)))return false;
      const fields=displayFields(benchmark);
      if(!fields)return false;
      try{
        const data=JSON.stringify(fields);
        if(Buffer.byteLength(data)>2097152)return false;
        await ensureSchema();
        const {rows}=await pool.query(`
          INSERT INTO benchmark_display_snapshot AS old (observed_at,payload)
          SELECT $1::timestamptz,$2::jsonb WHERE $1::timestamptz>now()-interval '24 hours' AND $1::timestamptz<=now()
          ON CONFLICT (singleton) DO UPDATE SET observed_at=excluded.observed_at,payload=excluded.payload
          WHERE old.observed_at<=excluded.observed_at OR old.observed_at>now() OR old.payload->>'engine_version'<>$3
          RETURNING singleton`,[new Date(Math.min(...times)).toISOString(),data,ENGINE_VERSION]);
        return rows.length===1;
      }catch{console.warn('[benchmark-snapshot] write failed');return false}
    },
    async read(benchmark){
      if(!outage(benchmark))return null;
      try{
        await ensureSchema();
        const {rows:[row]}=await pool.query(`
          SELECT observed_at,payload FROM benchmark_display_snapshot
          WHERE observed_at>now()-interval '24 hours' AND observed_at<=now() AND payload->>'engine_version'=$1`,[ENGINE_VERSION]);
        if(!row)return null;
        const fields=displayFields(row.payload),at=new Date(row.observed_at).getTime(),now=Date.now();
        return fields&&at<=now&&at>now-day?{observed_at:new Date(at).toISOString(),...fields}:null;
      }catch{console.warn('[benchmark-snapshot] read failed');return null}
    }
  };
}
