import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const script = await readFile(new URL('../public/market-share-goals.js', import.meta.url), 'utf8');
const {reports} = JSON.parse(await readFile(new URL('../src/bthk-archive.json', import.meta.url), 'utf8'));
const q3 = reports.find(r => r.key === '2026-Q3');

function setup(t, report = q3, history = reports) {
  const {window} = new JSDOM('<div id="ms-goals-area"></div>', {runScripts:'outside-only'});
  t.after(() => window.close());
  window.eval(script);
  const container = window.document.querySelector('#ms-goals-area');
  window.MarketPulseGoals.render(container, report, history);
  const get = name => container.querySelector(`[data-result="${name}"]`).textContent;
  const set = (key, value) => {
    const field = container.querySelector(`[data-goal="${key}"]`);
    field.value = value;
    field.dispatchEvent(new window.Event('input', {bubbles:true}));
  };
  const preset = name => container.querySelector(`[data-preset="${name}"]`).click();
  return {container, get, set, preset};
}

test('BTHK simulator uses whole lines, separate transfer and growth models and editable local goals', t => {
  const {get,set} = setup(t);
  assert.equal(get('mobile-gap'), '1,72 puan kaldı');
  assert.equal(get('isp-gap'), '1,70 puan kaldı');
  assert.match(get('mobile-estimate'), /2028 Q4/);
  assert.equal(get('transfer'), '17.172 hat');
  assert.equal(get('growth'), '38.160 hat');
  set('mobile', '53,28');
  assert.equal(get('transfer'), '0 hat');
  assert.equal(get('growth'), '0 hat');
  assert.match(get('mobile-estimate'), /ulaşıldı/);
  set('isp', '20.30');
  assert.match(get('isp-estimate'), /ulaşıldı/);
  for (const invalid of ['', 'NaN', '100', '53,333', '-1', '0']) {
    set('mobile', invalid);
    assert.equal(get('transfer'), '—');
    assert.equal(get('growth'), '—');
  }
  assert.deepEqual(q3.active, [532371, 466798]);
});

test('quarter estimate excludes future observations, refuses missing periods and nonpositive trends', t => {
  const sample = [
    {key:'2025-Q3', active:[50,50], subscribers:{Lifecell:21}},
    {key:'2025-Q4', active:[51,49], subscribers:{Lifecell:20}},
    {key:'2026-Q1', active:[52,48], subscribers:{Lifecell:19}},
    {key:'2026-Q2', active:[90,10], subscribers:{Lifecell:90}}
  ];
  const {get} = setup(t, sample[2], sample);
  assert.match(get('mobile-estimate'), /2026 Q4/);
  assert.match(get('isp-estimate'), /artış yok/);
  const broken = setup(t, sample[2], [sample[0], sample[2]]);
  assert.match(broken.get('mobile-estimate'), /en az üç/);
  const missing = setup(t, {...q3, subscribers:{}});
  assert.match(missing.get('isp-gap'), /açıklanmadı/);
});

test('net scenarios with optional avoided churn always recalculate from the selected snapshot', t => {
  const {get,set,preset} = setup(t);
  assert.equal(get('projection'), '%53,28');
  preset('kktcell');
  assert.equal(get('projection'), '%53,74');
  preset('telsim');
  assert.equal(get('projection'), '%52,49');
  preset('both');
  assert.equal(get('projection'), '%52,96');
  set('basis', '40000');
  set('retained', '2,5');
  assert.equal(get('projection'), '%53,00');
  assert.match(get('extra'), /Ek korunan 1.000 hat/);
  set('retained', '2.5');
  assert.equal(get('kktcell'), 'KKTCELL 543.371');
  preset('reset');
  set('kktcell', '17172');
  set('telsim', '-17172');
  assert.equal(get('projection'), '%55,00');
  assert.match(get('remaining'), /hedefe ulaşılıyor/);
  assert.match(get('extra'), /999.169 aktif hat/);
});

test('invalid cohort, rates, fractional lines and zero market cannot generate scenario results', t => {
  const {container,get,set,preset} = setup(t);
  const scenario = container.querySelector('[data-scenario]');
  for (const [k,v] of [['basis', '532372'], ['basis', '0'], ['retained', '101'], ['kktcell','-532372'], ['telsim','0.5']]) {
    set(k,v);
    assert.equal(scenario.hidden, true);
    assert.ok(get('error'));
    preset('reset');
    assert.equal(scenario.hidden, false);
  }
  set('kktcell','-532371');
  set('telsim','-466798');
  assert.equal(scenario.hidden, true);
  assert.match(get('error'), /sıfır/);
});
