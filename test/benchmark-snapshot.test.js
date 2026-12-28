import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createBenchmarkSnapshotStore} from '../src/benchmark-snapshot.js';
import {KKTCELL_SOURCES,buildBenchmark,parseCatalog} from '../src/kktcell-benchmark.js';

const iso=time=>new Date(time).toISOString();
function fixture(time=Date.now()-60000){
  const kktcell_sources=KKTCELL_SOURCES.map((s,i)=>({...s,observed_at:iso(time-i*1000),ok:true,parsed_count:1,core_count:1}));
  const cards=kktcell_sources.flatMap(s=>parseCatalog('<a href="/paketler/'+s.slug.slice(8)+'/turbo">Turbo 10 '+
    (s.type==='prepaid'?'Faturasız':'Faturalı')+' 10 GB INTERNET 999 TL/AY</a>',s));
  const telsim=[{id:7,current_name:'Super Simple 10',source_slug:'faturali',active:true,data_gb:10,price_try:999}];
  const decision={telsim_product_id:7,decision:'primary',kktcell_product_key:cards[1].product_url};
  return {...buildBenchmark(telsim,cards,[decision],{sources:kktcell_sources}),kktcell_sources};
}
function outage(b,...errors){
  return {...b,kktcell_sources:b.kktcell_sources.map((s,i)=>errors[i]?{...s,ok:false,error:errors[i]}:s)};
}

test('complete persisted display survives restart, retains oldest observation and never returns for denials',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const store=createBenchmarkSnapshotStore(db),b=fixture();
  assert.equal(await store.save(b),true);
  const restarted=createBenchmarkSnapshotStore(db);
  const failed=outage(b,'ETIMEDOUT','HTTP 503');
  const snapshot=await restarted.read(failed);
  assert.equal(snapshot.observed_at,b.kktcell_sources.at(-1).observed_at);
  for(const key of ['engine_version','total_matches','matches','secondary_matches','segments','counts',
    'overall_score','segment_scores','segment_summary']){
    assert.deepEqual(snapshot[key],JSON.parse(JSON.stringify(b[key])));
  }
  assert.deepEqual(snapshot.matching,{effective_counts:b.matching.effective_counts});
  assert.equal(snapshot.kktcell_sources,undefined);
  assert.equal(await store.read(b),null);
  for(const reason of ['HTTP 403','HTTP 429','CERT_HAS_EXPIRED','bad redirect','invalid parser']){
    assert.equal(await store.read(outage(b,'ETIMEDOUT',reason)),null);
  }
  assert.equal(await store.read({...failed,engine_version:'previous'}),null);
  assert.equal(await store.save(fixture(Date.now()-120000)),false);
  assert.equal(await store.save(fixture(Date.now()-10000)),true);
  assert.equal((await db.query('SELECT * FROM benchmark_display_snapshot')).rows.length,1);
  for(const age of ["now()-interval '25 hours'","now()+interval '1 hour'"]){
    await db.query('UPDATE benchmark_display_snapshot SET observed_at='+age);
    assert.equal(await store.read(failed),null);
  }
  await db.query("UPDATE benchmark_display_snapshot SET observed_at=now(),payload=payload||'{\"engine_version\":\"old\"}'");
  assert.equal(await store.read(failed),null);
});

test('missing, declined, inconsistent, future, stale and oversized observations cannot be saved',async()=>{
  const b=fixture(),sources=b.kktcell_sources;
  let queries=0;
  const store=createBenchmarkSnapshotStore({query(){queries++;throw Error('unexpected query')}});
  for(const update of [{engine_version:'old'},{kktcell_sources:sources.slice(1)},
    {kktcell_sources:[...sources.slice(1),sources[1]]},{kktcell_error:'timeout'},
    {history_capture:{persisted:false}},{total_matches:0,matches:[]},{total_matches:3},
    {matches:[{text:'x'.repeat(2097152)}]},...[
      {stale:true},{core_count:0},{parsed_count:0},{transport:'retained'},{ok:false},{observed_at:null},
      {observed_at:iso(Date.now()+3600000)},{observed_at:iso(Date.now()-86400000)}
    ].map(patch=>({kktcell_sources:[{...sources[0],...patch},...sources.slice(1)]}))]){
    assert.equal(await store.save({...b,...update}),false);
  }
  assert.equal(queries,0);
});
