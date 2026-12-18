import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const script = await readFile(new URL('../public/market-share-review.js',import.meta.url),'utf8');
const archive = JSON.parse(await readFile(new URL('../src/bthk-archive.json',import.meta.url),'utf8'));
const tick = () => new Promise(resolve=>setImmediate(resolve));

function fixture(t) {
  const {window} = new JSDOM('<div id="ms-review"></div>', {runScripts:'outside-only',url:'https://demo.invalid/'});
  t.after(()=>window.close());
  const root = window.document.querySelector('#ms-review');
  window.MarketPulseAccess = {isAdmin:()=>true};
  window.document.documentElement.dataset.userRole = 'admin';
  window.eval(script);
  const url = 'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20Q4%20Raporu.pdf';
  const key = '2026-Q4';
  const report = {...structuredClone(archive.reports.at(-1)), key, url, previousMobileSales:123456,
    published:'Mart 2027',publishedYear:2027,postpaidMix:[81.5,77.9],netPorts:null};
  const item = {key,hash:'e'.repeat(64),status:'pending',url,report,issues:[]};
  const admin = {auto:true,ai:true,notify:true,queue:[item],recipients:['private@example.invalid'],
    latest:{started_at:'2026-12-18T07:15:00Z',state:'ok',output:{checked:1,staged:1,unchanged:0}}};
  const calls = [];
  let result = {ok:true,json:async()=>({recent:true})};
  window.fetch = async (path,options) => {calls.push({path,options});return result;};
  const find = css=>root.querySelector(css);
  const draw = (refresh = async()=>admin) => window.MarketPulseReview.render(root,admin,refresh);
  return {window,root,find,draw,item,admin,calls,respond:response=>{result=response;}};
}

test('BTHK review renders only for admins, lists original pages and omits contacts', t=>{
  const {window,root,find,draw,item,admin} = fixture(t);
  window.MarketPulseAccess.isAdmin = ()=>false;
  draw();
  assert.equal(root.innerHTML,'');
  window.MarketPulseAccess.isAdmin = ()=>true;
  window.document.documentElement.dataset.userRole = 'pending';
  draw();
  assert.equal(root.innerHTML,'');
  window.document.documentElement.dataset.userRole = 'admin';
  draw();
  assert.match(root.textContent,/09:15 · Asia\/Famagusta/);
  assert.match(root.textContent,/18\.12\.2026 09:15/);
  assert.match(root.textContent,/532\.371/);
  assert.match(root.textContent,/123\.456/);
  assert.match(root.textContent,/Mart 2027 yayını/);
  assert.match(root.textContent,/81,5/);
  assert.match(root.textContent,/doğrulanamadı/);
  assert.match(root.textContent,/OpenAI/);
  assert.match(root.textContent,/e-postayla/);
  assert.equal(root.querySelectorAll('.msr-shares tbody tr').length,22);
  assert.equal(find('.msr-tables a').href,item.url+'#page=18');
  assert.equal(find('.msr-shares a').href,item.url+'#page=54');
  assert.doesNotMatch(root.innerHTML,/private@example/);
  admin.auto=false;
  admin.ai=false;
  admin.notify=false;
  draw();
  assert.doesNotMatch(root.textContent,/OpenAI|e-postayla|Asia\/Famagusta/);
});

test('invalid BTHK review and untrusted text cannot inject markup or enable approval', t=>{
  const {root,find,draw,item,calls} = fixture(t);
  item.issues = ['<img src=x onerror=alert()>'];
  item.report.period = '<script>alert(1)</script>';
  item.url = 'javascript:alert(1)';
  draw();
  assert.match(root.textContent,/<img src=/);
  assert.equal(find('a,script,img,[data-confirm]'),null);
  assert.ok(find('[data-approve]').disabled);
  find('[data-approve]').click();
  assert.equal(calls.length,0);
  item.status = 'invalid';
  item.report = null;
  draw();
  assert.ok(find('[data-approve]').disabled);
});

test('BTHK approval needs explicit confirmation and posts the exact pending hash once', async t=>{
  const {find,draw,item,admin,respond,calls} = fixture(t);
  let done;
  const response = new Promise(resolve=>{done=resolve;});
  respond(response);
  draw(async()=>({...admin,queue:[]}));
  const approve = find('[data-approve]');
  approve.click();
  assert.equal(calls.length,0);
  find('[data-confirm]').click();
  approve.click();
  approve.click();
  find('[data-review="check"]').click();
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/api/bthk/2026-Q4/approve');
  const req = calls[0].options;
  assert.equal(req.method,'POST');
  assert.equal(req.headers['Content-Type'],'application/json');
  assert.equal(req.mode,'same-origin');
  assert.equal(req.credentials,'same-origin');
  assert.deepEqual(JSON.parse(req.body),{hash:item.hash,ai:admin.ai,notify:admin.notify});
  done({ok:true,json:async()=>({approved:true,analysis:'error',email:'unknown'})});
  await tick();
  assert.match(find('[role=status]').textContent,/yayımlandı.*oluşturulamadı.*doğrulanamadı/);
  assert.equal(find('[data-approve]'),null);
});

test('manual BTHK check refreshes, handles stale versions and locks the display after refresh failure',async t=>{
  const {find,draw,respond,calls,admin} = fixture(t);
  let fail = false;
  draw(async()=>{if(fail)throw new Error('test');return admin;});
  find('[data-review="check"]').click();
  await tick();
  assert.equal(calls[0].path,'/api/bthk/check');
  assert.equal(calls[0].options.body,'{}');
  assert.match(find('[role=status]').textContent,/10 dakika/);
  respond({ok:false,status:409});
  find('[data-confirm]').click();
  find('[data-approve]').click();
  await tick();
  assert.match(find('[role=status]').textContent,/Sürüm/);
  assert.equal(find('[data-confirm]').checked,false);
  fail=true;
  find('[data-review="refresh"]').click();
  await tick();
  assert.match(find('[role=status]').textContent,/yenilenemedi/);
  assert.equal(find('[data-confirm]').disabled,true);
  fail=false;
  find('[data-review="refresh"]').click();
  await tick();
  assert.equal(find('[data-confirm]').disabled,false);
  assert.equal(calls.length,2);
});
