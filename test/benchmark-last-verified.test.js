import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const script=await readFile(new URL('../public/benchmark.js',import.meta.url),'utf8');
const observed_at='2026-12-28T12:06:00.000Z';
const match=name=>({segment:'Genel',match_status:'Primary',position:'PARITY',
  telsim:{name:'Rakip'},kktcell:{name,price_try:899},recommendation:'Eski öneri'});
const snapshot={observed_at,engine_version:'2.4',matches:[match('Doğrulanan paket')],
  overall_score:{score:68},segments:['Genel'],segment_scores:[{segment:'Genel',score:68}]};

async function fixture(t,admin){
  const dom=new JSDOM('<nav class="section-nav"></nav><section id="overview"></section>',
    {url:'https://marketspulse.cloud',runScripts:'outside-only'});
  const w=dom.window;
  t.after(()=>w.close());
  w.Date.now=()=>Date.parse('2026-12-28T13:06:00.000Z');
  const data={engine_version:'2.4',matches:[match('Kısmi veri')],overall_score:{score:24},
    kktcell_sources:[{ok:false,name:'Faturalı',stale:true,observed_at,parsed_count:43},
      {ok:true,name:'GNÇ'}],last_verified:snapshot};
  w.MarketPulseAccess={isAdmin:()=>admin};
  w.fetch=async url=>({ok:true,json:async()=>url==='/api/benchmark'?data:{}});
  w.eval(script);
  await new Promise(resolve=>setTimeout(resolve,0));
  return {w,d:w.document,data};
}

for(const admin of [false,true])test('last complete comparison stays dated and separate from the live response, admin='+admin,async t=>{
  const {w,d,data}=await fixture(t,admin);
  assert.match(d.querySelector('.bm-coverage[role=status]').textContent,/Son doğrulanmış karşılaştırma.*28 Aralık 2026.*14:06 \(KKTC\)/);
  assert.match(d.querySelector('.bm-table tbody').textContent,/Doğrulanan paket/);
  assert.match(d.querySelector('.bm-mobile').textContent,/Doğrulanan paket/);
  assert.match(d.body.textContent,/68\/100/);
  assert.doesNotMatch(d.body.textContent,/Kısmi veri|24\/100|Eski öneri|Canlı motor/);
  assert.equal(data.matches[0].kktcell.name,'Kısmi veri');
  if(admin){
    assert.match(d.querySelector('.bm-source-list').textContent,/FaturalıHATA.*Son doğrulanmış kayıt.*43 ürün.*GNÇSAĞLIKLI/s);
  }else assert.doesNotMatch(d.body.textContent,/Primary|motor|Kaynak Sağlığı/);
  w.setBmSegment('Genel');
  assert.match(d.querySelector('.bm-coverage').textContent,/son tam kontrole/);
  data.kktcell_sources=[{ok:true,name:'Faturalı'}];
  await w.loadBenchmark();
  assert.equal(d.querySelector('.bm-coverage'),null);
  assert.doesNotMatch(d.body.textContent,/Doğrulanan paket/);
  assert.match(d.body.textContent,/Kısmi veri/);
});

test('missing, expired, future or wrong-engine snapshots never hide partial or unavailable coverage',async t=>{
  const {w,d,data}=await fixture(t,false);
  for(const invalid of [undefined,{...snapshot,observed_at:'2026-12-27T13:06:00Z'},
    {...snapshot,observed_at:'2026-12-28T14:06:00Z'},{...snapshot,engine_version:'1.0'}]){
    w.renderBenchmark({...data,last_verified:invalid});
    assert.match(d.querySelector('.bm-coverage').textContent,/Güncel karşılaştırma eksik/);
    assert.doesNotMatch(d.body.textContent,/Doğrulanan paket/);
    assert.match(d.body.textContent,/Kısmi veri/);
  }
  w.renderBenchmark({...data,matches:[],last_verified:null});
  assert.equal(d.querySelector('.bm-kpis'),null);
  assert.match(d.querySelector('.bm-coverage').textContent,/kontrol edilemedi/);
  assert.doesNotMatch(d.body.textContent,/karşılaştırılabilir ürün yok/);
});

test('a separate history outage does not erase the dated price comparison',async t=>{
  const {w,d,data}=await fixture(t,false);
  w.fetch=async url=>{
    if(url.includes('benchmark-history'))throw Error('offline');
    return {ok:true,json:async()=>data};
  };
  await w.loadBenchmark();
  assert.match(d.querySelector('.bm-coverage').textContent,/son tam kontrole/);
  assert.match(d.querySelector('.bm-mobile').textContent,/Doğrulanan paket/);
});
