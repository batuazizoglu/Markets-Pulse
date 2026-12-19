import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const archive=JSON.parse(await readFile(new URL('../src/bthk-archive.json',import.meta.url)));
const scripts = await Promise.all(['market-share-goals','market-share'].map(name =>
  readFile(new URL('../public/' + name + '.js', import.meta.url), 'utf8')));

function fixture(t) {
  const {window} = new JSDOM('<section id="market-share-section"></section>', {runScripts:'outside-only'});
  t.after(() => window.close());
  window.MarketPulseBthk=archive;
  for (const script of scripts) window.eval(script);
  window.MarketPulseShare.activate();
  const find = css => window.document.querySelector(css);
  const texts = css => Array.from(window.document.querySelectorAll(css), el => el.textContent.trim());
  const select = value => find('[data-ms-value="' + value + '"]').click();
  return {window, find, texts, select};
}

test('BTHK mobile uses headcounts before rounding and distinguishes active from registered lines', t => {
  const {find, texts, select} = fixture(t);
  assert.deepEqual(texts('[aria-pressed=true]'), ['Q3', 'Aktif hat', 'Abone']);
  assert.deepEqual(texts('.ms-ring strong'), ['999.169']);
  assert.deepEqual(texts('.ms-op .ms-label span'), ['532.371 hat', '466.798 hat']);
  assert.deepEqual(texts('.ms-value strong'), ['%53,28', '%46,72']);
  assert.deepEqual(texts('.ms-op .ms-delta'), ['+0,74 puan', '−0,74 puan']);
  assert.match(find('.ms-plot svg').getAttribute('aria-label'), /Q1 %51,92.*Q2 %52,54.*Q3 %53,28/);
  select('registered');
  assert.deepEqual(texts('.ms-ring strong'), ['1.220.622']);
  assert.deepEqual(texts('.ms-value strong'), ['%57,86', '%42,14']);
  assert.deepEqual(texts('.ms-op .ms-delta'), ['−1,13 puan', '+1,13 puan']);
  assert.match(find('.ms-plot svg').getAttribute('aria-label'), /Q1 %57,71.*Q2 %58,99.*Q3 %57,86/);
  select('Q2');
  assert.deepEqual(texts('.ms-ring strong'), ['1.214.157']);
  select('active');
  assert.deepEqual(texts('.ms-ring strong'), ['957.443']);
  // Subtracting already rounded shares (52.54 − 51.92) would give 0.62 pp.
  assert.deepEqual(texts('.ms-op .ms-delta'), ['+0,61 puan', '−0,61 puan']);
  select('Q1');
  assert.deepEqual(texts('.ms-ring strong'), ['951.356']);
  assert.deepEqual(texts('.ms-op .ms-delta'), ['+0,29 puan', '−0,29 puan']);
  assert.match(find('.ms-mobile .ms-foot').textContent,/2025 Q4/);
  select('registered');
  assert.deepEqual(texts('.ms-ring strong'), ['1.193.119']);
});

test('ISP changes keep the focused control and the surrounding report in place', t => {
  const {window, find, texts} = fixture(t);
  const buttons = ['revenue','subscribers'].map(key => find('[data-ms-value="' + key + '"]'));
  const trend = find('.ms-trend');
  const notes = find('.ms-notes');
  for (const button of buttons) {
    button.focus();
    button.click();
    assert.equal(window.document.activeElement, button);
    assert.deepEqual(texts('.ms-isp [aria-pressed=true]'), [button.textContent]);
    const copy = texts('.ms-isp-comparison [aria-hidden=false]');
    assert.equal(copy.length, 1);
    assert.ok(copy[0].includes(button.textContent.toLocaleLowerCase('tr-TR') + ' payı farkı'));
    assert.equal(find('.ms-trend'), trend);
    assert.equal(find('.ms-notes'), notes);
    assert.equal(find('.ms-bars thead th:nth-child(2)').textContent, button.textContent + ' payı');
  }
});

test('BTHK ISP lists preserve reported groups, rounding and unreported previous shares', t => {
  const {window, find, texts, select} = fixture(t);
  const names = () => texts('.ms-bars tbody th');
  const row = name => texts('.ms-bars tbody tr:nth-child(' + (names().indexOf(name) + 1) + ') td');
  assert.deepEqual(names(), ['Netonline', 'Lifecell', 'Vodafone', 'Arınet Security', 'Cypking',
    'Flytom', 'Comtech', 'SurfaceNet', 'Primenet', 'Towernet', 'Diğer']);
  assert.deepEqual(row('Lifecell'), ['%20,3', '−0,9 puan']);
  assert.deepEqual(row('Vodafone'), ['%8,3', '0,0 puan']);
  select('revenue');
  assert.deepEqual(names(), ['Netonline', 'Lifecell', 'Vodafone', 'Arınet Security', 'KKTCELL',
    'SurfaceNet', 'Flytom', 'Cypking', 'Primenet', 'Cyprus Skynet', 'Diğer']);
  assert.deepEqual(row('KKTCELL'), ['%3,3', '0,0 puan']);
  assert.deepEqual(row('Lifecell'), ['%24,4', '−2,7 puan']);
  assert.deepEqual(row('Primenet'), ['%1,5', '—']);
  find('details').open = true;
  select('Q2');
  window.MarketPulseShare.activate();
  assert.deepEqual(texts('[aria-pressed=true]'), ['Q2', 'Aktif hat', 'Gelir']);
  assert.equal(find('details').open, true);
  assert.equal(names().includes('Primenet'), false);
  assert.deepEqual(row('Haypem'), ['%0,9', '—']);
  select('Q1');
  assert.deepEqual(row('Lifecell'), ['%27,8','+1,8 puan']);
  assert.deepEqual(row('Primenet'), ['%2,7','+0,8 puan']);
});

test('Each selected period links to its own BTHK publication and PDF evidence', t => {
  const {find, texts, select} = fixture(t);
  assert.equal(texts('.ms-books > div').length, 3);
  for (const id of ['Q1', 'Q2', 'Q3']) {
    select(id);
    const url = 'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20' + id + '%20Raporu.pdf';
    assert.equal(find('.ms-actions a').href, url);
    assert.equal(find('.ms-mobile a').href, url + '#page=18');
    assert.equal(find('.ms-isp a').href, url + '#page=54');
    assert.equal(find('.ms-detail a').href, url + '#page=28');
    assert.match(find('.ms-notes h2').textContent, new RegExp(id));
  }
});

test('BTHK CSV includes all periods, original counts, decimal commas and source pages', async t => {
  const {window, find, select} = fixture(t);
  let blob, download;
  window.Blob = Blob;
  window.URL.createObjectURL = value => { blob = value; return 'blob:export'; };
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { download = this.download; };
  select('Q1');
  find('[data-ms-download]').click();
  assert.equal(download, 'BTHK-pazar-payi.csv');
  const csv = await blob.text();
  assert.match(csv, /"Q1";"Mobil";"KKTCELL";"Aktif hat";"493986";"hat";".*Q1%20Raporu.pdf#page=18"/);
  assert.match(csv, /"Q2";"İSS";"Toplam";"İSS geliri";"615763132";"TL";".*Q2%20Raporu.pdf#page=56"/);
  assert.match(csv, /"Q3";"Mobil";"KKTCELL";"Aktif hat payı";"53,28";"%"/);
  assert.match(csv, /"Q3";"İSS";"Lifecell";"Gelir payı";"24,4";"%";".*Q3%20Raporu.pdf#page=54"/);
  assert.doesNotMatch(csv, /"2026";"Q2";"İSS";"Primenet";"Gelir payı"/);
});

test('BTHK archive supports a continuous history, a previous-year view and source-specific notes',t=>{
  const {window,find,texts}=fixture(t);
  const change=(key,value)=>{
    const el=find(`[data-ms-select="${key}"]`);
    el.value=value;
    el.dispatchEvent(new window.Event('change',{bubbles:true}));
  };
  assert.equal(archive.reports.length,15);
  for(const [index,r] of archive.reports.entries()){
    assert.equal(r.key,`${2023+Math.floor(index/4)}-Q${index%4+1}`);
    assert.equal(new URL(r.url).host,'www.bthk.org');
    for(const k of ['subscribers','revenue']){
      const total=Object.values(r[k]).reduce((a,b)=>a+b,0);
      assert.ok(Math.abs(total-100)<.45);
    }
  }
  find('[data-view-ms="trends"]').click();
  assert.equal(texts('.ms-track button').length,15);
  assert.match(find('.ms-matrix').textContent,/0,74 puan/);
  change('metric','ports');
  assert.match(find('.ms-matrix').textContent,/≈ −95/);
  change('year','2023');
  find('[data-ms-value=Q1]').click();
  assert.equal(texts('.ms-track button').length,1);
  assert.match(find('.ms-matrix').textContent,/2.543/);
  assert.match(find('.ms-matrix a').href,/2023%20Q3%20Raporu.pdf#page=21/);
  find('[data-view-ms="summary"]').click();
  assert.equal(find('.ms-op .ms-delta'),null);
  assert.equal(find('.ms-bars thead tr').cells.length,2);
  assert.equal(texts('.ms-bars tbody tr').length,7);
  find('[data-ms-value=revenue]').click();
  assert.match(find('.ms-bars').textContent,/52,2/);
  assert.doesNotMatch(find('.ms-layout').textContent,/undefined|NaN|Infinity/);
});

test('standalone view has working goals, archive jumps and no live service actions',t=>{
  const {find,texts}=fixture(t);
  find('[data-view-ms="goals"]').click();
  assert.match(find('[data-result=transfer]').textContent,/17.172/);
  find('[data-view-ms="strategy"]').click();
  assert.equal(find('[data-analyze]'),null);
  find('[data-view-ms="archive"]').click();
  assert.equal(texts('.ms-archive button').length,15);
  assert.equal(find('#ms-review'),null);
  find('[data-jump="2025-Q4"]').click();
  assert.equal(find('.ms-ring strong').textContent,'957.927');
});

test('app context ignores stale requests and escapes event and AI text, approval refreshes the archive',async t=>{
  const {window}=new JSDOM('<section id="market-share-section"></section>',{runScripts:'outside-only'});
  t.after(()=>window.close());
  const find=s=>window.document.querySelector(s);
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const next={...archive.reports.at(-1),id:'Q4',key:'2026-Q4',period:'Ekim – Aralık',
    published:'Mart 2027',url:'https://www.bthk.org/Documents/raporlar/pazar-verileri-sektorel-raporlar/2026%20Q4%20Raporu.pdf',
    previousMobileSales:1073475981,insights:[]};
  const item={key:next.key,status:'pending',hash:'a'.repeat(64),report:next,issues:[],url:next.url};
  let publish=false,finish;
  const response=value=>({ok:true,json:async()=>value});
  window.fetch=async(path,options)=>{
    if(path==='/api/bthk/reports')return response({...archive,
      reports:publish?[...archive.reports,next]:archive.reports,
      admin:{auto:false,ai:true,notify:false,queue:publish?[]:[item]}});
    if(path.endsWith('/approve')){
      assert.deepEqual(JSON.parse(options.body),{hash:item.hash,ai:true,notify:false});
      publish=true;
      return response({approved:true,analysis:'ok',email:'off'});
    }
    const result={counts:{GSM:1},events:[{day:'2026-04-04',type:'GSM',title:'<img src=x>',detail:'Fiyat değişti'}],notes:[]};
    if(path.endsWith('-Q3/context'))return new Promise(resolve=>{
      finish=()=>resolve(response({...result,events:[],notes:['Eski dönem']}));
    });
    if(path.endsWith('/analysis'))return response({analysis:{summary:'<svg onload=alert(1)>',strengths:[],risks:[],actions:[],priorities:[]}});
    return response(result);
  };
  window.eval(await readFile(new URL('../public/market-share-review.js',import.meta.url),'utf8'));
  for(const s of scripts)window.eval(s);
  await window.MarketPulseShare.activate();
  find('[data-view-ms="strategy"]').click();
  find('[data-ms-value="Q2"]').click();
  await tick();finish();await tick();
  assert.match(find('#ms-events').textContent,/Fiyat değişti/);
  assert.doesNotMatch(find('#ms-events').textContent,/Eski dönem/);
  assert.equal(find('#ms-events img'),null);
  find('[data-analyze]').click();await tick();
  assert.match(find('#ms-ai').textContent,/svg onload/);
  assert.equal(find('#ms-ai svg'),null);
  find('[data-view-ms="archive"]').click();
  find('[data-confirm]').click();
  find('[data-approve]').click();await tick();
  assert.equal(find('[data-ms-value=Q4]').getAttribute('aria-pressed'),'true');
  assert.equal(find('[data-approve]'),null);
  assert.match(find('#ms-review').textContent,/yayımlandı/);
});
