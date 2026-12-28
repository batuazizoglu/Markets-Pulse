import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {
  HOME_INTERNET_SOURCES, getHomeInternetMarket, marketPayload,
  parseDynamicLifecellVariant, parserFor, scanHomeInternet
} from '../src/home-internet.js';

const source=slug=>HOME_INTERNET_SOURCES.find(s=>s.slug===slug);
const hub=source('kktcell-superbox'),detail=source('lifecell-digital-superbox');
const tiers=[[413,50,'1.400'],[399,100,'1.700'],[400,200,'2.500'],[401,300,'3.900']];
const cards=tiers.map(([id,speed,price])=>
  '<a class="c-home-superbox-pack" href="https://online.lifecelldigital.com/ev-interneti-basvurusu?priceId='+id+'">'+
    '<div class="c-h-pack-title">Superbox 5G Evinde</div><div class="c-h-pack-benefits">'+speed+' Mbps 12 Ay Taahhüt</div>'+
    '<span class="active-price"><span>'+price+'</span><sup>TL/AY</sup></span></a>').join('');
const popular=parserFor(hub,cards).products;
const variants=tiers.flatMap(([,speed,price])=>parseDynamicLifecellVariant(detail,{
  heading:'Superbox 5G Evinde',option_text:'',
  card_text:'Superbox 5G Evinde '+speed+' Mbps '+price+' TL/AY 12 Aylık Abonelik'
},true));

test('four Superbox offers in the market and summary retain eight independent observations',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(SCHEMA_SQL);
  const summaries=[];
  t.mock.method(console,'log',(tag,data)=>{if(tag==='[home-internet-summary]')summaries.push(JSON.parse(data))});
  const scan=await scanHomeInternet(db,{sources:[detail,hub],fetcher:async source=>({
    ok:true,products:source.slug===hub.slug?popular:[...variants].reverse()
  })});
  assert.ok(scan.ok);
  assert.equal(scan.sources.length,2);
  assert.ok(scan.sources.every(s=>s.parsed_count===4&&s.meta.cross_check==='matched'));
  const [summary]=summaries;
  assert.deepEqual([summary.healthy_sources,summary.total,summary.fwa,summary.superbox,summary.priced],[2,4,4,4,4]);
  const market=await getHomeInternetMarket(db);
  assert.equal(market.products.length,4);
  assert.equal(market.metrics.superbox_products,4);
  assert.equal(market.fwa_products.length,4);
  assert.equal(market.fwa_comparison.superbox_count,4);
  assert.deepEqual(market.products.map(p=>p.product_url),popular.map(p=>p.product_url));
  for(const company of ['lifecell','kktcell'])assert.equal(market.companies.find(c=>c.id===company).current_products,4);
  const snapshots=await db.query('SELECT jsonb_array_length(payload_json) AS n FROM home_internet_scans');
  assert.deepEqual(snapshots.rows.map(r=>r.n),[4,4]);
});

const now='2026-12-28T07:00:00Z';
const scan=(source,products,captured_at=now)=>({
  source_slug:source.slug,captured_at,status:products?'ok':'error',payload_json:products||[],
  parsed_count:products?.length||0,source_meta_json:{parser_version:'home-isp-2',source_revision:source.revision}
});
const market=(latest,lastGood=[])=>marketPayload(latest,[],lastGood,{now});

test('one live site wins over its stale twin without treating the other site as healthy',()=>{
  for(const [active,failed,live,old] of [[detail,hub,variants,popular],[hub,detail,popular,variants]]){
    const data=market([scan(active,live),scan(failed,null)],[scan(failed,old,'2026-12-27T20:00:00Z')]);
    assert.equal(data.fwa_comparison.superbox_count,4);
    assert.equal(data.products.length,4);
    assert.ok(data.products.every(p=>!p.stale&&p.source_slug===active.slug));
    const missing=data.sources.find(s=>s.slug===failed.slug);
    assert.deepEqual([missing.status,missing.retained_count,missing.parsed_count],['error',4,0]);
    assert.equal(data.companies.find(c=>c.id===failed.company_ids[0]).current_products,0);
  }
});

test('two stale copies show the last verification only and cannot supply current comparisons',()=>{
  const data=market([scan(hub,null),scan(detail,null)],[
    scan(hub,popular,'2026-12-26T14:00:00Z'),scan(detail,variants,'2026-12-27T22:00:00Z')
  ]);
  assert.equal(data.products.length,4);
  assert.ok(data.products.every(p=>p.stale&&p.source_slug===detail.slug&&p.market_score===null));
  assert.equal(data.fwa_comparison.superbox_count,0);
  assert.equal(data.metrics.priced_products,0);
});

test('different offers, incomplete fields and ambiguous matches are never collapsed',()=>{
  for(const patch of [{name:'Superbox 5G İşte'},{duration_months:6},{bonus_months:2},{price_monthly_try:1450},
    {data_limit_gb:600},{unlimited:true},{install_fee_try:0},{technology:'4.5G FWA'},{speed_down_mbps:null}]){
    const data=market([scan(hub,[popular[0]]),scan(detail,[{...variants[0],...patch}])]);
    assert.equal(data.products.length,2,JSON.stringify(patch));
  }
  const sameSite=[popular[0],{...popular[0],product_key:'different-id'}];
  assert.equal(market([scan(hub,sameSite)]).products.length,2);
  assert.equal(market([scan(hub,sameSite),scan(detail,[variants[0]])]).products.length,3);
});
