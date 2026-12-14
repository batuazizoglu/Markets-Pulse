import {after,before,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {SOURCE_DEFS} from '../src/config.js';
import {queueGsmChangeNotification} from '../src/gsm-change-email.js';

const savedDatabaseUrl=process.env.DATABASE_URL;
process.env.DATABASE_URL='postgres://test:test@localhost/unused_variant_test';
const {scanSource}=await import('../src/scanner.js');
const {pool:unusedPool}=await import('../src/db.js');
if(savedDatabaseUrl===undefined)delete process.env.DATABASE_URL;
else process.env.DATABASE_URL=savedDatabaseUrl;

const source={id:1,...SOURCE_DEFS.find(item=>item.slug==='diger-faturali')};
const path=new URL(source.url).pathname;
let db;
before(async()=>{
  db=new PGlite();
  await db.exec(SCHEMA_SQL);
  await db.query('INSERT INTO sources(id,slug,name,url) VALUES($1,$2,$3,$4)',[source.id,source.slug,source.name,source.url]);
});
beforeEach(async()=>{await db.exec('TRUNCATE products,scans,gsm_change_notifications CASCADE')});
after(async()=>{await db?.close();await unusedPool.end()});

const offer=(id,price)=>({id,price});
const original=[offer(595,649),offer(549,799)];
const equal=[offer(549,799),offer(595,799)];
function page(items,{slots=items,secondGrid=false,cta=true}={}){
  const name='Super Simple 30';
  const cards=items.map(item=>`<div><div class="shadow-full"><div class="rounded-t">${name}</div><div>
    <h1 class="text-2xl">30 GB</h1><p>Aşım Yok</p><p>500 DK Ada İçi &amp; TR ve 100 SMS</p>
    <div><span>₺</span><h1 class="text-4xl">${item.price}</h1> / ay</div>
    <button>Detayları Göster</button>${cta?'<button>Hemen Başvur</button>':''}</div></div></div>`).join('');
  const nav=`<nav><a class="active_filter" href="${path}">Tümü</a>
    <a href="${path}?menu=numara-tasima-teklifleri">Numara Taşıma Teklifleri</a>
    <a href="${path}?menu=yeni-musteri-alimi-teklifleri">Yeni Müşteri Alımı Teklifleri</a>
    <a href="${path}?menu=faturali-hatta-gecis-teklifleri">Faturalı Hatta Geçiş Teklifleri</a></nav>`;
  let script='';
  if(slots){
    const entries=slots.map(({id,price},i)=>['$','div',String(i),{children:['$','$L1',null,{
      activeMenu:path.split('/').at(-1),packageData:{id,attributes:{title:name,Internet_Quota:'30 GB',Price:price}}
    }]}]);
    const key=i=>(i+16).toString(16);
    const refs=entries.map((_,i)=>'$L'+key(i));
    const grid=children=>['$','div',null,{className:'max-w-4xl grid grid-cols-1',children}];
    const record=(id,data)=>id+':'+JSON.stringify(data)+'\n';
    const flight=record('0',grid(refs))+(secondGrid?record('2',grid([...refs].reverse())):'')+
      entries.map((entry,i)=>record(key(i),entry)).join('');
    script='<script>self.__next_f.push('+JSON.stringify([1,flight])+')</script>';
  }
  return `<html><body>${nav}<div class="grid">${cards}</div>${script}</body></html>`;
}

const scan=(html,client=db)=>scanSource(source,{db:client,fetchPage:async()=>({ok:true,status:200,url:source.url,text:async()=>html}),
  captureEvidence:async()=>({fullPage:Buffer.from('full'),focused:Buffer.from('focus')})});
const rows=async sql=>(await db.query(sql)).rows;
async function baseline(items=original,options){
  const result=await scan(page(items,options));
  assert.equal(result.ok,true,result.error);
  assert.equal(result.baseline,true);
  assert.equal(result.changes,0);
  assert.equal(result.parsed_count,items.length);
  return (await rows('SELECT product_id FROM product_versions ORDER BY price_try')).map(row=>row.product_id);
}

async function assertProducts(ids){
  assert.deepEqual(await rows('SELECT id,active,missing_count FROM products ORDER BY id'),
    ids.map(id=>({id,active:true,missing_count:0})));
}

async function assertPriceChanges(html,expected){
  const result=await scan(html);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.parsed_count,2);
  assert.equal(result.changes,expected.length);
  const events=await db.query('SELECT product_id,change_type,field_name,old_value,new_value FROM changes WHERE scan_id=$1 ORDER BY product_id',[result.scan_id]);
  assert.deepEqual(events.rows,expected.map(([product_id,old_value,new_value])=>({
    product_id,change_type:'field_changed',field_name:'Fiyat',old_value:String(old_value),new_value:String(new_value)
  })));
  return result.scan_id;
}

async function catalogue(){
  return {
    products:await rows('SELECT * FROM products ORDER BY id'),
    versions:await rows('SELECT * FROM product_versions ORDER BY id'),
    changes:await rows('SELECT * FROM changes ORDER BY id'),
    notifications:await rows('SELECT * FROM gsm_change_notifications ORDER BY batch_key')
  };
}
async function assertRejected(html){
  const before=await catalogue();
  const result=await scan(html);
  assert.equal(result.ok,false);
  assert.match(result.error,/TARIFF_CONTRACT_ERROR/);
  const stored=(await db.query('SELECT status,error FROM scans WHERE id=$1',[result.scan_id])).rows[0];
  assert.equal(stored.status,'error');
  assert.match(stored.error,/TARIFF_CONTRACT_ERROR/);
  assert.equal((await queueGsmChangeNotification(db,[result.scan_id])).status,'no_changes');
  assert.deepEqual(await catalogue(),before);
}

test('reordered variants converge, repeat and split with the original product IDs and one notification for the initial increase',async()=>{
  const [first,second]=await baseline();
  const changed=await assertPriceChanges(page(equal),[[first,649,799]]);
  await assertProducts([first,second]);
  const queued=await queueGsmChangeNotification(db,[changed]);
  assert.equal(queued.queued,true);
  assert.equal(queued.change_count,1);
  const repeat=await assertPriceChanges(page([...equal].reverse()),[]);
  assert.equal((await queueGsmChangeNotification(db,[repeat])).status,'no_changes');
  assert.equal((await queueGsmChangeNotification(db,[changed,repeat])).queued,false);
  const state=await catalogue();
  assert.equal(state.notifications.length,1);
  assert.equal(state.versions.length,3);
  assert.equal(state.changes.length,1);
  await assertProducts([first,second]);

  // The 649 price now belongs to the other supplier ID. Position and historical
  // price would both pick the wrong product. A further price swap must also stick.
  await assertPriceChanges(page([offer(549,649),offer(595,799)]),[[second,799,649]]);
  await assertPriceChanges(page(original),[[first,799,649],[second,649,799]]);
  await assertProducts([first,second]);
});

test('legacy raw text ending in a purchase control still proves the archived offer when the current controls disappear',async()=>{
  const ids=await baseline();
  // The current parser stops at the detail button. Older versions retained the CTA.
  await db.query("UPDATE product_versions SET raw_text=raw_text || ' | Hemen Başvur'");
  const history=await rows('SELECT * FROM product_versions ORDER BY id');
  await assertPriceChanges(page(equal,{cta:false}),[[ids[0],649,799]]);
  await assertProducts(ids);
  assert.deepEqual((await catalogue()).versions.slice(0,2),history);
});

test('a current supplier grid cannot retroactively identify a baseline without archived supplier evidence',async()=>{
  await baseline(original,{slots:null});
  await assertRejected(page(equal));
});

test('an archived page must match the successful scan fingerprint',async()=>{
  await baseline();
  await db.query("UPDATE scans SET page_hash=repeat('0',64)");
  await assertRejected(page(equal));
});

test('all latest versions need both the archived hash and the observed text',async()=>{
  await baseline();
  await db.query("UPDATE product_versions SET product_hash=repeat('0',64) WHERE price_try=799");
  await assertRejected(page(equal));
});

test('archived hash and text cannot override contradictory stored price or benefit fields',async()=>{
  await baseline();
  await db.query('UPDATE product_versions SET price_try=655 WHERE price_try=649');
  await assertRejected(page(equal));
  await db.query('UPDATE product_versions SET price_try=649, sms=300 WHERE price_try=655');
  await assertRejected(page(equal));
  assert.deepEqual(await rows('SELECT * FROM tariff_slot_bindings'),[]);
});

test('an old snapshot cannot bind a later price reversal after two evidence writes fail',async()=>{
  await baseline();
  const noSnapshots={
    transaction:callback=>db.transaction(callback),
    query(sql,args){
      if (/INSERT INTO snapshots/.test(sql)) throw new Error('Injected snapshot failure');
      return db.query(sql,args);
    }
  };
  for (const offers of [[offer(595,749),offer(549,899)],[offer(595,799),offer(549,649)]]) {
    const result=await scan(page(offers),noSnapshots);
    assert.equal(result.ok,true);
    assert.match(result.evidence_error,/Injected snapshot failure/);
  }
  assert.equal((await rows('SELECT id FROM snapshots')).length,1);
  await assertRejected(page(equal));
  assert.deepEqual(await rows('SELECT * FROM tariff_slot_bindings'),[]);
});

test('a raw text mismatch outside the purchase control is unsafe even with the original hash',async()=>{
  await baseline();
  await db.query("UPDATE product_versions SET raw_text=replace(raw_text,'500 DK','600 DK') WHERE price_try=649");
  await assertRejected(page(equal));
});

test('conflicting grids, duplicate or replaced IDs, missing slots and CMS price disagreement cannot prove convergence',async()=>{
  await baseline();
  await assertRejected(page(equal,{secondGrid:true}));
  await assertRejected(page([equal[0],equal[0]]));
  await assertRejected(page([equal[0],offer(900,799)]));
  await assertRejected(page(equal,{slots:[equal[0]]}));
  await assertRejected(page(equal,{slots:[equal[0],offer(595,649)]}));
});

test('two matching prices cannot establish continuity for a three-variant group with mixed terms',async()=>{
  const third=offer(700,899);
  await baseline([...original,third]);
  await assertRejected(page([...equal,third]));
  await assertRejected(page(equal));
});

test('publication failure rolls back the first binding together with the price event',async()=>{
  const [first]=await baseline();
  const before=await catalogue();
  const failingDb={
    query:(...args)=>db.query(...args),
    transaction:callback=>db.transaction(tx=>callback({query(sql,args){
      if(/UPDATE scans[\s\S]*status='ok'/.test(sql))throw new Error('Injected publication failure');
      return tx.query(sql,args);
    }}))
  };
  const failed=await scan(page(equal),failingDb);
  assert.equal(failed.ok,false);
  assert.match(failed.error,/Injected publication failure/);
  assert.equal((await queueGsmChangeNotification(db,[failed.scan_id])).status,'no_changes');
  assert.deepEqual(await catalogue(),before);
  // An unbound, non-colliding pair can still be scanned without supplier IDs.
  // A leaked binding would reject that scan.
  await assertPriceChanges(page(original,{slots:null}),[]);
  await assertPriceChanges(page(equal),[[first,649,799]]);
});

test('after convergence a missing or replaced ID rejects even a non-colliding split without losing the prior binding',async()=>{
  const [first,second]=await baseline();
  const changed=await assertPriceChanges(page(equal),[[first,649,799]]);
  await queueGsmChangeNotification(db,[changed]);
  await assertRejected(page([offer(595,899),offer(900,799)]));
  await assertRejected(page([offer(595,899)]));
  await assertRejected(page(original,{slots:null}));
  await assertPriceChanges(page([offer(595,899),offer(549,799)]),[[first,799,899]]);
  await assertProducts([first,second]);
});
