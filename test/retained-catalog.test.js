import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createMobileCatalog,KKTCELL_SOURCES as mobile,extractProductCards} from '../src/kktcell-benchmark.js';
import {createMobileSnapshotStore} from '../src/mobile-snapshots.js';

const hour=3600000;
const html=(s,n=3)=>Array.from({length:n},(_,i)=>
  '<a href="/paketler/'+s.slug.slice(8)+'/turbo-'+i+'">Turbo '+i+' '+(s.type==='prepaid'?'Faturasız':'Faturalı')+
  ' 10 GB INTERNET 999 TL/AY</a>').join('');
const direct=url=>new Response(html(mobile.find(s=>s.url===url)));
const timeout=()=>{throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT'})};
const stamp=ms=>new Date(ms).toISOString();

test('direct observations survive process restart without entering fresh rows on partial or failed fetch',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const store=createMobileSnapshotStore(db);
  const request=t.mock.method(globalThis,'fetch',direct);
  const first=await createMobileCatalog({store})();
  assert.equal(first.rows.length,12);
  assert.ok(first.sources.every(s=>s.ok&&s.observed_at));
  const [a,b]=mobile;
  const saved=await store.read(a.slug);
  assert.equal(saved.observed_at.toISOString(),first.sources[0].observed_at);
  for(const time of [Date.now()+hour,Date.now()-25*hour,saved.observed_at.getTime()-1]){
    assert.equal(await store.save(a.slug,{...saved,observed_at:stamp(time)}),false);
  }
  request.mock.mockImplementation(url=>{
    if(url.endsWith('/faturasiz'))return timeout();
    if(url===b.url)return new Response(html(b,1));
    return direct(url);
  });
  const result=await createMobileCatalog({store:createMobileSnapshotStore(db)})();
  assert.equal(result.rows.length,6);
  assert.ok(result.rows.every(r=>![a.slug,b.slug].includes(r.source_slug)));
  assert.equal(result.retained_rows.length,6);
  for(const [i,s] of result.sources.slice(0,2).entries()){
    assert.ok(!s.ok&&s.stale&&s.transport==='retained'&&s.error);
    assert.equal(s.parsed_count,3);
    assert.equal(s.observed_at,first.sources[i].observed_at);
    assert.equal((await store.read(s.slug)).parsed_count,3);
    assert.equal(result.retained_rows.filter(r=>r.source_slug===s.slug&&r.stale&&r.observed_at===s.observed_at).length,3);
  }
  // An old parser may have accepted cards that no longer validate.
  await db.query('UPDATE mobile_catalog_snapshots SET core_count=2 WHERE slug=$1',[b.slug]);
  const recovered=await createMobileCatalog({store})();
  assert.equal(recovered.sources[1].ok,true);
  assert.equal((await store.read(b.slug)).parsed_count,1);
});

test('retry in one minute, expire retained rows at 24h even during a cache hit, then recover',async t=>{
  let time=Date.now();
  const request=t.mock.method(globalThis,'fetch',direct);
  const read=createMobileCatalog({now:()=>time});
  await read();
  time+=24*hour-90000;
  request.mock.mockImplementation(timeout);
  const failed=await read();
  assert.equal(failed.rows.length,0);
  assert.equal(failed.retained_rows.length,12);
  time+=59999;
  assert.equal(await read(),failed);
  time++;
  assert.notEqual(await read(),failed);
  time+=30000;
  assert.equal((await read()).retained_rows.length,0);
  request.mock.mockImplementation(direct);
  time+=60000;
  const fresh=await read();
  assert.equal(fresh.rows.length,12);
  assert.equal(fresh.retained_rows.length,0);
  assert.equal(fresh.error,null);
});

test('invalid, future or expired stored cards cannot block valid fresh updates or leak into retained rows',async t=>{
  const now=Date.now();
  const bad=[{parsed_count:80},{core_count:2},{observed_at:stamp(now+1)},{observed_at:stamp(now-24*hour)}];
  const store={read:async slug=>{
    const i=mobile.findIndex(s=>s.slug===slug),s=mobile[i];
    return {parsed_count:3,core_count:3,cards:extractProductCards(html(s),s),observed_at:stamp(now),...bad[i]};
  },save:async()=>true};
  const request=t.mock.method(globalThis,'fetch',timeout);
  const read=createMobileCatalog({store,now:()=>now});
  assert.equal((await read()).retained_rows.length,0);
  request.mock.mockImplementation(url=>new Response(html(mobile.find(s=>s.url===url),1)));
  assert.equal((await read(true)).rows.length,4);
});

test('reject future and expired fallback evidence, preserve its actual timestamp across retries',async t=>{
  const now=Date.now(),saved=[];
  t.mock.method(globalThis,'fetch',timeout);
  const store={read:async()=>null,save:async(slug,item)=>{saved.push(item);return true}};
  let observed_at;
  const read=createMobileCatalog({store,now:()=>now,backup:async s=>({url:s.url,html:html(s),observed_at})});
  for(observed_at of [stamp(now+1),stamp(now-hour),'invalid']){
    assert.equal((await read(true)).rows.length,0);
  }
  assert.equal(saved.length,0);
  observed_at=stamp(now-5000);
  const fresh=await read(true);
  assert.equal(saved.length,4);
  assert.ok(fresh.sources.every(s=>s.observed_at===observed_at&&s.transport==='apify'));
  observed_at=stamp(now-6000);
  const failed=await read(true);
  assert.equal(failed.rows.length,0);
  assert.equal(failed.retained_rows.length,12);
  assert.ok(failed.sources.every(s=>s.observed_at===stamp(now-5000)&&s.stale));
  assert.equal(saved.length,4);
});

test('a cloud page that expires during the batch cannot be scored',async t=>{
  let time=Date.now();
  const observed_at=stamp(time-hour+5);
  t.mock.method(globalThis,'fetch',timeout);
  const read=createMobileCatalog({now:()=>time,backup:async s=>{
    if(s===mobile.at(-1)){
      await new Promise(resolve=>setImmediate(resolve));
      time+=10;
    }
    return {url:s.url,html:html(s),observed_at};
  }});
  const result=await read();
  assert.equal(result.rows.length,0);
  assert.ok(result.sources.every(s=>!s.ok));
  assert.equal(result.retained_rows.length,9);
});
