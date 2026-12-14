import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {HOME_INTERNET_SOURCES,fetchSource,getHomeInternetMarket,parserFor,scanHomeInternet} from '../src/home-internet.js';
import {SCHEMA_SQL} from '../src/schema.js';

const source=slug=>HOME_INTERNET_SOURCES.find(s=>s.slug===slug);
const parse=(slug,html)=>parserFor(source(slug),html).products;

const catalogue=(count,items)=>`<h1>Nethouse İnternet Paketleri</h1><span>${count}</span> paket
  <ul>${items}</ul><button>Tümünü Görüntüle (${count})</button>
  <h3>Fiber paketlerimiz çok yakında</h3><p>999 TL</p>`;
const card=(name,id,down,price,note='')=>`<li><h3>${name}</h3>
  <div>${down} Mbps'e kadar hız</div><div><strong>${price}</strong>₺</div>
  <div>12 Ay toplam · aylık ~641 ₺</div><p>${note}</p>
  <ul><li>${down} Mbps İndirme Hızı (Download)</li>
  ${id?'<li>2 Mbps Yükleme Hızı (Upload)</li>':''}</ul>
  <a href="${id?'/basvuru?paket='+id:'#'}">Şimdi Başvur</a></li>`;
const net=card('NET 5',6052,5,'7.695','12 Ay Alana 2 Ay Bedava');
const air=card('AIRFIBER 50',null,50,'11.500','Ücretsiz Kurulum');

test('Nethouse separates card totals from rounded monthly labels and campaign months',()=>{
  const rows=parse('nethouse-home',catalogue(4,net+card('VDSL 16',10086,16,'9.515')+air+card('AIRFIBER 50 GAMER / STREAMER',null,50,'16.500')));
  assert.deepEqual(rows.map(x=>[x.technology,x.speed_down_mbps,x.speed_up_mbps,x.total_price_try]),[
    ['WDSL',5,2,7695],['VDSL',16,2,9515],['Airfiber',50,null,11500],['Airfiber',50,null,16500]]);
  assert.equal(rows[0].product_key,'nethouse-home|6052');
  assert.equal(rows[0].duration_months,12);
  assert.equal(rows[0].bonus_months,2);
  assert.equal(rows[0].effective_monthly_try,549.64);
  assert.equal(rows[2].install_fee_try,0);
  assert.equal(new Set(rows.map(x=>x.product_key)).size,4);
  const [changed]=parse('nethouse-home',catalogue(1,net.replace('7.695','8.250')));
  assert.equal(changed.product_key,rows[0].product_key);
  assert.equal(changed.total_price_try,8250);
});

test('Nethouse rejects incomplete, contradictory or ambiguous lists without borrowing a price',()=>{
  for(const partial of [
    catalogue(3,net+air),catalogue(2,net+net),catalogue(2,net.replace('7.695','')+air),
    catalogue(2,net.replace('12 Ay Alana','6 Ay Alana')+air),
    catalogue(2,net.replace('5 Mbps İndirme','10 Mbps İndirme')+air),
    catalogue(2,net.replace('6052','6052&paket=6102')+air),
    catalogue(2,net.replace('/basvuru','https://other.invalid/basvuru')+air),
    catalogue(2,net+air).replace('(2)','(4)'),
    catalogue(1,net).replace('7.695','7.695 ₺ 12 Ay toplam 6.995')
  ])assert.deepEqual(parse('nethouse-home',partial),[]);
  assert.deepEqual(parse('multimax-home',catalogue(1,net)),[]);
});

const pricing=(name,rows)=>`<article><h3>${name}</h3><table><caption>${name} paket fiyatları</caption>
  <thead><tr><th>Süre</th><th>Fiyat</th></tr></thead>
  <tbody>${rows.map(([term,value])=>`<tr><th>${term}</th><td>${value}</td></tr>`).join('')}</tbody></table></article>`;
const gold=pricing('Gold',[['1 ay','₺950'],['6 ay + 1 ay','₺5.500'],['12 ay + 2 ay','₺9.500']]);
const adsl=pricing('4 Mbit',[['1 ay','₺400'],['12 ay','₺3.800']]);
test('Gold Surf price tables preserve terms, gifts, and separate ADSL from WDSL',()=>{
  const rows=parse('goldsurf-home',gold+adsl+pricing('Basic',[['1 ay','₺750']]));
  assert.deepEqual(rows.map(x=>[x.technology,x.speed_down_mbps,x.duration_months,x.bonus_months,x.total_price_try]),[
    ['WDSL',null,1,0,950],['WDSL',null,6,1,5500],['WDSL',null,12,2,9500],
    ['ADSL',4,1,0,400],['ADSL',4,12,0,3800],['WDSL',null,1,0,750]]);
  assert.equal(rows[2].effective_monthly_try,678.57);
  assert.equal(parse('goldsurf-home',gold.replace('+ 2 ay','+ 3 ay'))[2].product_key,rows[2].product_key);
});
test('Gold Surf ambiguous terms and missing or duplicate prices invalidate the catalogue',()=>{
  for(const bad of [gold+gold,gold.replace('₺950',''),gold.replace('₺950','₺850 ₺950'),gold.replace('6 ay','3 gün'),gold.replace('Gold paket','Unknown paket')])
    assert.deepEqual(parse('goldsurf-home',bad+adsl),[]);
});
test('Gold Surf and PrimeNet require valid catalogue content after an availability failure',async t=>{
  const prime='<article class="pricecard"><div class="pkgtype">WDSL</div><h3>PRIME 6 MBIT WDSL</h3><div class="speed">6 Mbit</div><div class="price">950 ₺</div><p class="period">1 Ay</p></article>';
  const fetch=t.mock.method(globalThis,'fetch');
  for(const [slug,html] of [['goldsurf-home',gold],['primenet-home',prime],['primenet-business','<h2>Kurumsal İnternet Çözümleri</h2>']]){
    const s=source(slug);
    for(const valid of [true,false]){
      const calls=[];
      fetch.mock.mockImplementation(async url=>{
        calls.push(url);
        if(url===s.url){
          if(slug==='goldsurf-home')throw new DOMException('timeout','TimeoutError');
          return new Response('',{status:500});
        }
        return new Response(valid?html:'<h1>Bakım</h1>');
      });
      const result=await fetchSource(s);
      assert.deepEqual(calls,[s.url,s.fallback_urls[0]]);
      assert.equal(result.ok,valid);
      assert.equal(result.products.length>0,valid);
      assert.equal(result.meta.transport,'alternate');
    }
  }
});
const archivedPages=['airmax-home','cyprus-sky-home','goldsurf-home','longnet-home','primenet-home','primenet-business'];
test('unavailable fixed pages stay registered with official URLs while Nethouse remains monitored',()=>{
  const paths={
    'primenet-home':'https://www.primenet.com.tr/bireysel-internet-cozumleri',
    'primenet-business':'https://www.primenet.com.tr/kurumsal-internet-cozumleri',
    'nethouse-home':'https://nethouse.net/paketler'
  };
  for(const [slug,url] of Object.entries(paths))assert.equal(source(slug).url,url);
  assert.deepEqual(HOME_INTERNET_SOURCES.filter(s=>s.retired).map(s=>s.slug).sort(),[...archivedPages,'multimax-ozgur'].sort());
  for(const slug of [...archivedPages,'nethouse-home']){
    const s=source(slug);
    assert.ok(!s.catalog_source);
    for(const url of s.fallback_urls||[]){
      const alternate=new URL(url);
      assert.equal(alternate.protocol,'https:');
      assert.equal(alternate.hostname.replace(/^www\./,''),new URL(s.url).hostname.replace(/^www\./,''));
    }
  }
  assert.equal(source('nethouse-home').revision,2);
  assert.equal(source('goldsurf-home').revision,2);
});

test('retiring fixed pages skips collection and keeps past changes, company and social records',async()=>{
  const db=new PGlite();
  try{
    await db.exec(SCHEMA_SQL);
    // Reproduce two successful observations before the page was archived.
    const previous={...source('goldsurf-home'),retired:false};
    for(const price of ['950','990']){
      const products=parse(previous.slug,gold.replace('₺950','₺'+price));
      await scanHomeInternet(db,{sources:[previous],fetcher:async()=>({ok:true,products})});
    }
    const calls=[];
    await scanHomeInternet(db,{sources:[...archivedPages.map(source),source('nethouse-home')],fetcher:async s=>{
      calls.push(s.slug);
      return {ok:true,products:parse(s.slug,catalogue(1,net))};
    }});
    assert.deepEqual(calls,['nethouse-home']);
    const market=await getHomeInternetMarket(db,{now:new Date(Date.now()+1000)});
    assert.deepEqual(market.products.map(p=>p.source_slug),['nethouse-home']);
    assert.ok(market.changes.length>0);
    assert.ok(market.changes.every(c=>c.source_slug===previous.slug&&c.change_type==='field_changed'));
    for(const slug of archivedPages){
      const page=market.sources.find(s=>s.slug===slug);
      assert.equal(page.status,'archived');
      assert.equal(page.error,null);
      assert.equal(market.companies.find(c=>c.id===page.company_ids[0]).status,'archived');
      assert.ok(market.social.some(s=>s.brand===page.provider));
    }
    assert.equal(market.social.find(s=>s.brand==='Gold Surf').facebook,'https://www.facebook.com/goldsurf/');
  }finally{await db.close()}
});
