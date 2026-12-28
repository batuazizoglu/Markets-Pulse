import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBenchmark, extractProductCards, parseCatalog, parseCatalogCards } from '../src/kktcell-benchmark.js';

const source=slug=>({slug:'kktcell-'+slug,name:'KKTCELL '+slug,type:slug==='faturasiz'?'prepaid':'postpaid',url:'https://www.kktcell.com/'+slug});
const postpaid=source('faturali'),prepaid=source('faturasiz'),gnc=source('gnc');
const url='/paketler/faturali/turbo-300dk-10gb';
const sample='<a href="'+url+'"><h4>Turbo 300DK - 10GB</h4><span>Faturalı</span>'+
  '<div>10<sup>GB</sup></div><div>İNTERNET</div><div>300<sup>DK</sup></div>'+
  '<span class="pk-card-price">1.899 TL/AY</span><span class="pk-card-price active-price">1.639<sup>TL/AY</sup></span></a>';

test('official HTML and minimal public evidence retain the same product and current price',()=>{
  const cards=extractProductCards(sample,postpaid);
  assert.deepEqual(Object.keys(cards[0]).sort(),['href','name','raw']);
  const rows=parseCatalogCards(JSON.parse(JSON.stringify(cards)),postpaid);
  assert.deepEqual(rows,parseCatalog(sample,postpaid));
  assert.deepEqual(rows,parseCatalog(sample.replace(url,'https://www.kktcell.com'+url),postpaid));
  const [row]=rows;
  assert.equal(row.product_url,url);
  assert.equal(row.name,'Turbo 300DK - 10GB Faturalı');
  assert.equal(row.price_try,1639);
  assert.equal(row.local_tr_minutes,300);
  assert.equal(row.data_gb,10);
  assert.equal(row.effective_data_gb,10);
  assert.equal(row.is_core,true);
});

test('scored comparisons do not count title data again or lose an existing product decision',()=>{
  const ours=parseCatalog(sample,postpaid);
  const theirs=[{id:7,current_name:'Super Simple 10',source_slug:'faturali',active:true,data_gb:10,price_try:1639,local_tr_minutes:300}];
  const decision={telsim_product_id:7,decision:'primary',kktcell_product_key:url};
  const result=buildBenchmark(theirs,ours,[decision]);
  assert.equal(result.total_matches,1);
  assert.equal(result.matching.stale_override_count,0);
  assert.equal(result.matches[0].match_origin,'admin');
  assert.equal(result.matches[0].kktcell.effective_data_gb,10);
  assert.equal(result.matches[0].gaps.data_gb,0);
  assert.equal(result.matches[0].position,'PARITY');
});

test('core and social allowances stay distinct in both card orders',()=>{
  for(const body of ['40GB İNTERNET 50GB SOSYAL MEDYA','50GB SOSYAL MEDYADA GEÇERLİ 40GB INTERNET']){
    const [row]=parseCatalog('<a href="/paketler/gnc/gnc-max">GNÇ Max Faturalı '+body+' 700DK 1.299 TL/AY 6 AY TAAHHÜTLÜ</a>',gnc);
    assert.deepEqual([row.data_gb,row.bonus_data_gb,row.effective_data_gb,row.validity_days],[40,50,90,30]);
  }
});

test('explicit validity, MB, local currency and introductory tags are parsed from the offer body',()=>{
  const [offer]=parseCatalog('<a href="/paketler/faturasiz/go">5GB Hediye GO Faturasız 25<sup>GB</sup> İNTERNET 20<sup>GB</sup> SOSYAL MEDYA 1.799<sup>TL/AY</sup></a>',prepaid);
  assert.deepEqual([offer.data_gb,offer.bonus_data_gb,offer.price_try],[25,20,1799]);
  const [row]=parseCatalog('<a href="/paketler/faturasiz/turist">Turist 60GB Faturasız 60GB İNTERNET 599 TL/15 GÜN</a>',prepaid);
  assert.equal(row.effective_data_gb,60);
  assert.equal(row.validity_days,15);
  for(const [unit,days] of [['GÜN',1],['HAFTA',7],['AY',30]]){
    const [small]=parseCatalog('<a href="/paketler/faturasiz/kucuk">500MB Faturasız 500MB İNTERNET 574,90 TL/'+unit+'</a>',prepaid);
    assert.deepEqual([small.effective_data_gb,small.price_try,small.validity_days],[500/1024,574.90,days]);
  }
});

test('wrong billing, add-ons, closed plans and social-only offers never become core products',()=>{
  for(const body of ['GNÇ Ek 10GB Faturalı 10GB İNTERNET','GNÇ Genç Faturalı 5GB SOSYAL MEDYA','GNÇ Paket Faturalı 15GB İNTERNET YENİ ABONE ALIMINA KAPALI']){
    const [row]=parseCatalog('<a href="/paketler/gnc/ornek">'+body+' 499 TL/AY</a>',gnc);
    assert.equal(row.is_core,false);
  }
  assert.deepEqual(parseCatalog(sample.replace('Faturalı','Faturasız'),postpaid),[]);
  assert.deepEqual(parseCatalog('<h1>Bakım</h1>',postpaid),[]);
});

test('reject untrusted product identities, supplied metrics and conflicting evidence',()=>{
  const [card]=extractProductCards(sample,postpaid);
  assert.equal(parseCatalogCards([card,card],postpaid).length,1);
  for(const patch of [{name:'İsim değişti'},{price_try:1},{href:'https://unrelated.example'+url},
    {href:'/paketler/gnc/foo'},{href:'javascript:void(0)'},{href:'/paketler/faturali/../fake'},
    {raw:card.raw+' 599 TL/AY'},{raw:card.raw+'<script>'},{raw:card.raw.replace('1.639','1.63')}]){
    assert.throws(()=>parseCatalogCards([{...card,...patch}],postpaid),/Invalid KKTCELL/);
  }
  assert.throws(()=>parseCatalogCards([card,{...card,raw:card.raw.replace('1.639','1.679')}],postpaid),/Conflicting/);
  assert.throws(()=>parseCatalogCards(Array(251).fill(card),postpaid),/Invalid KKTCELL/);
});
