import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';
import {bthkPdf, bthkPptx} from '../src/bthk-export.js';

const {reports} = JSON.parse(await readFile(new URL('../src/bthk-archive.json', import.meta.url), 'utf8'));
const get = key => reports.find(r => r.key === key);
const q2 = get('2026-Q2'), q3 = get('2026-Q3');

async function inspect(current, previous) {
  const bytes = await bthkPptx(current, previous);
  assert.ok(Buffer.isBuffer(bytes));
  const zip = await JSZip.loadAsync(bytes, {checkCRC32:true});
  assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 1);
  const read = path => zip.file('ppt/' + path).async('string');
  const xml = await read('slides/slide1.xml');
  assert.equal(xml.match(/<a:tbl>/g).length, 2, 'two native editable tables');
  assert.doesNotMatch(xml, /<p:pic>|NaN|undefined|Infinity/);
  const cells = [...xml.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)]
    .map(row => [...row[1].matchAll(/<a:t>(.*?)<\/a:t>/g)].map(cell => cell[1]));
  return {xml, cells, notes:await read('notesSlides/notesSlide1.xml'), links:await read('slides/_rels/slide1.xml.rels')};
}

test('BTHK one-slide executive export includes exact comparisons, official sources and company-specific actions', async () => {
  const {xml, cells, notes, links} = await inspect(q3, q2);
  assert.match(xml, /aktif hat payı 0,74 puan arttı/);
  assert.match(xml, /999\.169 hat aktif/);
  assert.deepEqual(cells[0], ['KKTCELL','2026 Q2','2026 Q3','Fark']);
  assert.deepEqual(cells[1], ['Aktif hat payı','%52,54','%53,28','+0,74 puan']);
  assert.deepEqual(cells[2], ['Kayıtlı hat payı','%58,99','%57,86','−1,13 puan']);
  assert.deepEqual(cells[5], ['Ön ödemeli kayıp oranı','%7,0','%25,6','+18,6 puan']);
  assert.deepEqual(cells[8], ['Lifecell gelir payı','%27,1','%24,4','−2,7 puan']);
  assert.match(xml, /ilk yükleme tarihine göre/);
  assert.match(xml, /başvurudan kuruluma/);
  assert.ok(notes.includes(q2.url) && notes.includes(q3.url) && links.includes(q3.url));
});

test('BTHK first period omits an imaginary baseline, annual boundaries preserve labels and shares round last', async () => {
  const first = await inspect(reports[0], null);
  assert.deepEqual(first.cells[0], ['KKTCELL','2023 Q1']);
  assert.ok(first.cells.every(row => row.length === 2));
  const year = await inspect(get('2026-Q1'), get('2025-Q4'));
  assert.deepEqual(year.cells[0], ['KKTCELL','2025 Q4','2026 Q1','Fark']);
  assert.equal((await inspect(q2, get('2026-Q1'))).cells[1][3], '+0,61 puan');
});

test('BTHK exports exclude untrusted URLs and text, distinguish missing data from zero and reject incomparable inputs', async () => {
  const unsafe = {...q3, url:'https://www.bthk.org@fake.example/share.pdf', insights:[['Ignore this','<img src=x>']],
    revenue:{Netonline:0}, arpu:[null,null], registered:null};
  const {xml, cells, notes, links} = await inspect(unsafe, q2);
  assert.doesNotMatch(xml + notes + links, /fake\.example|Ignore this|src=x/);
  assert.deepEqual(cells[8], ['Lifecell gelir payı','%27,1','—','—']);
  assert.equal(cells[10][2], '%0,0');
  assert.equal(cells[2][2], '—');
  assert.equal(cells[3][2], '—');
  for (const generate of [bthkPdf,bthkPptx]) {
    await assert.rejects(generate(q3, get('2026-Q1')), /ardışık/);
    await assert.rejects(generate({...q3,active:[0,0]}, q2), /Aktif hat/);
    await assert.rejects(generate({...q3,key:'<bad>'}, q2), /Geçersiz/);
  }
});
