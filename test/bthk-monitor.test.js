import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {ensureBthkSchema,checkBthkReports,listBthkReports,approveBthkReport} from '../src/bthk-monitor.js';

const path = '/Documents/raporlar/pazar-verileri-sektorel-raporlar/';
const url = `https://www.bthk.org${path}2026%20Q4%20Raporu.pdf`;
const index = `<a href="${path}2026 Q3 Raporu.pdf">2026 – 3. Çeyrek</a>
  <a href="${url}">2026 – 4. Çeyrek</a>`;
const prior = {key:'2026-Q3', active:[532371,466798], registered:[706215,514407],
  arpu:[280.25,251.41], mobileSales:1073475981, ispSales:729699600};

function example() {
  const pages = Array(56).fill('');
  pages[0]='3 Aylık Veriler Raporu 2026 – 4. Çeyrek Yayın Tarihi: Mart 2027';
  pages[17]=`Mobil Abone Dağılımı 2026 dördüncü dönemi. 1,250,000 kayıtlı abonenin
    750,000 tanesi K.K. Turkcell. Kayıtlı abonelerin 500,000 tanesi ise Telsim.
    990,000 aktif abonenin 550,000 tanesi K.K. Turkcell. Aktif abonelerin 440,000 tanesi ise Telsim.`;
  pages[19]='En fazla faturalı aboneye K.K. Turkcell sahip. Abonelerinin %80,1 kadarı faturalı abonelerden. Turkcell’i %78.9 ile Telsim takip ediyor.';
  pages[20]=`2026 dördüncü dönem mobil numara taşıma sayısı bir önceki döneme kıyasla arttı ve 7,345 olarak gerçekleşmiştir.
    Telsim yaklaşık 175 abone kazanırken, Turkcell yaklaşık 175 abone kaybetti.`;
  pages[21]=`2026 dördüncü dönem K.K. Turkcell ve Telsim’in abone kayıp oranları faturalı hatlarda sırasıyla %2 ve %3,3
    ön ödemeli hatlarda ise sırasıyla %8.6 ve %17 olarak ölçüldü.`;
  pages[24]='Mobil Gelirler net satış gelirleri 2026- 4 2026- 3 2025- 4 Toplam Gelir 1,112,345,678 1,073,475,981 900,000,000';
  pages[27]='2026 dördüncü dönem K.K. Turkcell için aylık kullanıcı başına ortalama gelir 310,55 ₺ ve Telsim için 260.5 ₺';
  pages[53]=`İnternet Servis Sağlayıcı Pazar Payları Haberleşme Sağlayıcı Abone (%) Haberleşme Sağlayıcı Gelir (%)
    A 30.0% B 35.0% B 20.0% A 15.0% C 15.0% C 15.0% D 10.0% D 10.0%
    E 8.0% E 8.0% F 5.0% F 5.0% G 4.0% G 4.0% H 3.0% I 3.0% I 2.0% H 2.0% J 1.0% K 1.0% Diğer 2.0% Diğer 2.0%`;
  pages[55]='2026 dördüncü dönem internet servis sağlayıcılığına ilişkin toplam gelir yaklaşık 804,123,456 ₺';
  return pages;
}

test('BTHK stages verified candidates, isolates rejected revisions and requires an explicit approval of the exact latest hash',async t=>{
  const db = new PGlite();
  t.after(()=>db.close());
  await ensureBthkSchema(db);
  await ensureBthkSchema(db);
  let pages=example(), edition=0, reads=0, response304=false;
  const opts={prior,extractPages:async()=>pages,fetchImpl:async(href,opts)=>{
    assert.equal(opts.redirect,'manual');
    if (!href.endsWith('.pdf')) return new Response(index);
    assert.equal(href,url);
    reads++;
    if (response304) {
      assert.equal(opts.headers['If-None-Match'],'"v0"');
      return new Response(null,{status:304});
    }
    return new Response('%PDF-'+edition,{headers:{ETag:`"v${edition}"`}});
  }};
  const check=()=>checkBthkReports(db,opts);
  const admin=()=>listBthkReports(db,{admin:true});
  const visible=()=>listBthkReports(db);
  const approve=hash=>approveBthkReport(db,'2026-Q4',{prior,hash,actor:'admin-1'});
  const noFuture=await checkBthkReports(db,{prior, fetchImpl:async href=>{
    assert.equal(href,'https://www.bthk.org/pazar-verileri-sektorel-raporlar/');
    return new Response(index.replace(url,'https://elsewhere.test/2026-Q4.pdf'));
  }});
  assert.deepEqual(noFuture,{checked:0,staged:[],unchanged:0});
  const [first]=(await check()).staged;
  assert.equal(first.status,'pending');
  assert.equal(first.report.publishedYear,2027);
  assert.equal(first.report.published,'Mart 2027');
  assert.deepEqual(first.report.postpaidMix,[80.1,78.9]);
  assert.equal(first.report.netPorts,-175);
  assert.deepEqual(first.report.active,[550000,440000]);
  assert.deepEqual(first.report.arpu,[310.55,260.5]);
  assert.deepEqual(first.report.prepaidLoss,[8.6,17]);
  assert.equal(first.report.ports,7345);
  assert.equal(first.report.mobileSales,1112345678);
  assert.equal(first.report.ispSales,804123456);
  assert.equal(first.report.pages.isp,54);
  assert.deepEqual(Object.keys(first.report.revenue).slice(0,2),['B','A']);
  assert.equal(first.report.subscribers.A,30);
  assert.deepEqual(await visible(),[]);
  assert.equal((await admin()).length,1);
  response304=true;
  assert.deepEqual(await check(),{checked:1,staged:[],unchanged:1});
  assert.equal(reads,2);
  response304=false;
  await assert.rejects(approve('a'.repeat(64)),{status:409});
  const withdrawn=await checkBthkReports(db,{prior, fetchImpl:async()=>new Response(index.split('\n')[0])});
  assert.equal(withdrawn.staged[0].status,'invalid');
  await assert.rejects(approve(first.hash),{status:409});
  assert.equal((await check()).staged[0].status,'pending');
  assert.equal((await approve(first.hash)).status,'approved');
  await assert.rejects(approve(first.hash),{status:409});
  assert.equal((await visible())[0].hash,first.hash);
  for (const [page,before,after] of [
    [0,'4. Çeyrek','3. Çeyrek'],[17,'990,000','995,000'],[24,'1,073,475,981','1,000,000,000'],
    [21,'%8.6','%105'],[53,'A 30.0','A 32.0'],[53,'B 20.0','A 20.0'],[27,'310,55','5000,55']
  ]) {
    edition++;
    pages=example();
    pages[page]=pages[page].replace(before,after);
    const [bad]=(await check()).staged;
    assert.equal(bad.status,'invalid',before);
    assert.ok(bad.issues.length);
    await assert.rejects(approve(bad.hash),{status:409});
    assert.equal((await visible())[0].hash,first.hash);
    assert.equal((await admin()).length,2);
  }
  pages=example();
  edition++;
  const [second]=(await check()).staged;
  edition++;
  pages[20]=pages[20].replace('7,345','7,347');
  pages[20]=pages[20].replace('175 abone kazanırken','230 abone kazanırken');
  const [third]=(await check()).staged;
  assert.equal(third.report.netPorts,null);
  await assert.rejects(approve(second.hash),{status:409});
  assert.equal((await check()).unchanged,1);
  await approve(third.hash);
  const published=await visible();
  assert.equal(published.length,1);
  assert.equal(published[0].report.ports,7347);
  const {rows}=await db.query("SELECT approved_by FROM bthk_reports WHERE status='approved'");
  assert.equal(rows.length,2);
  assert.equal(rows[1].approved_by,'admin-1');
});

test('BTHK index refuses ambiguous quarters, unexpected origins and oversized responses',async()=>{
  for (const response of [
    new Response(index.replace('2026 – 4','2027 – 4')),
    new Response('<html>Giriş gerekiyor</html>'),
    new Response('body',{headers:{'content-length':'3000000'}}),
    Response.redirect('https://www.bthk.org.example.org/wrong.pdf',302)
  ]) {
    let calls=0;
    await assert.rejects(checkBthkReports(null,{prior, fetchImpl:async()=>{calls++;return response}}),{status:502});
    assert.equal(calls,1);
  }
});
