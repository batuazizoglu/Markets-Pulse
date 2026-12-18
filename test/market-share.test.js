import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const scripts = await Promise.all(['market-share-data', 'market-share'].map(name =>
  readFile(new URL('../public/' + name + '.js', import.meta.url), 'utf8')));

function fixture(t) {
  const {window} = new JSDOM('<section id="market-share-section"></section>', {runScripts:'outside-only'});
  t.after(() => window.close());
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
  assert.equal(find('.ms-op .ms-delta'), null);
  assert.equal(find('.ms-bars thead tr').cells.length, 2);
  select('registered');
  assert.deepEqual(texts('.ms-ring strong'), ['1.193.119']);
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
  assert.deepEqual(row('Lifecell'), ['%27,8']);
  assert.deepEqual(row('Primenet'), ['%2,7']);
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
  assert.equal(download, 'BTHK-2026-pazar-payi.csv');
  const csv = await blob.text();
  assert.match(csv, /"Q1";"Mobil";"KKTCELL";"Aktif hat";"493986";"hat";".*Q1%20Raporu.pdf#page=18"/);
  assert.match(csv, /"Q2";"İSS";"Toplam";"İSS geliri";"615763132";"TL";".*Q2%20Raporu.pdf#page=56"/);
  assert.match(csv, /"Q3";"Mobil";"KKTCELL";"Aktif hat payı";"53,28";"%"/);
  assert.match(csv, /"Q3";"İSS";"Lifecell";"Gelir payı";"24,4";"%";".*Q3%20Raporu.pdf#page=54"/);
  assert.doesNotMatch(csv, /"Q2";"İSS";"Primenet";"Gelir payı"/);
});
