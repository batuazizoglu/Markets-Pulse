import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createCatalogStore } from '../src/catalog-reservations.js';

test('cloud reservation and write fences are shared across store instances', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const a = createCatalogStore(db), b = createCatalogStore(db);
  const attempts = await Promise.all([a.reserve(), b.reserve(), a.reserve(), b.reserve()]);
  const ids = attempts.filter(Boolean);
  assert.equal(ids.length, 1);
  const [id] = ids;
  assert.equal(await b.reserve(), null);
  const slug = 'kktcell-faturali';
  assert.equal(await b.read(slug), null);
  assert.equal(await a.save(id, {}), false);
  assert.equal(await a.save(id, {[slug]: {observed_at: 'invalid'}}), false);
  const now = (await db.query('SELECT statement_timestamp() AS ts')).rows[0].ts;
  const page = {url: 'https://www.kktcell.com/faturali', observed_at: now.toISOString(), html: '<a>sample</a>'};
  const pages = {[slug]: page, 'lifecell-digital-superbox': {observed_at: page.observed_at, variants: [{heading:'5G'}]}};
  assert.equal(await a.save(id, {[slug]: {...page, ok:false}}), false);
  const writes = await Promise.all([a.save(id, pages, 0.013), b.save(id, pages, 0.013)]);
  assert.equal(writes.filter(Boolean).length, 1);
  assert.equal(await a.save(id, {[slug]: {...page, html:'replacement'}}), false);
  assert.deepEqual(await b.read(slug), page);
  assert.deepEqual(await a.read('lifecell-digital-superbox'), pages['lifecell-digital-superbox']);
  assert.equal(await b.read('missing'), null);
  const row = (await db.query('SELECT reserved_usd,usage_usd FROM catalog_reservations')).rows[0];
  assert.equal(Number(row.reserved_usd), 0.02);
  assert.equal(Number(row.usage_usd), 0.013);
});

// Hold the SQL statement clock at explicit instants to test rollover and DST.
function controlled(db) {
  let at;
  const pool = {query: (sql, args) => db.query(sql.replaceAll('statement_timestamp()', "TIMESTAMPTZ '" + at + "'"), args)};
  return {store:createCatalogStore(pool), setTime:date => {at = new Date(date).toISOString();}};
}

test('hour rollover prevents stale evidence, and old page payloads expire without refunding starts', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const {store,setTime} = controlled(db);
  const pages = {example:{observed_at:'2026-12-27T23:59:58Z', html:'sample'}};
  setTime('2026-12-27T23:59:59Z');
  const first = await store.reserve();
  assert.ok(await store.save(first,pages));
  setTime('2026-12-28T00:00:01Z');
  assert.equal(await store.read('example'),null);
  const second = await store.reserve();
  assert.ok(second && first !== second);
  assert.equal(await store.save(second,pages),false);
  setTime('2026-12-28T01:00:01Z');
  assert.equal(await store.save(second,{example:{observed_at:'2026-12-28T01:00:00Z',html:'late'}}),false);
  assert.ok(await store.reserve());
  const {rows} = await db.query('SELECT count(*)::int AS starts, count(pages)::int AS payloads FROM catalog_reservations');
  assert.deepEqual(rows,[{starts:3,payloads:0}]);
  setTime('2027-01-01T01:00:00Z');
  assert.ok(await store.reserve());
  assert.equal((await db.query('SELECT * FROM catalog_reservations')).rows.length,1);
});

test('the 25-hour Famagusta day allows 24 attempts total, including failed runs', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.query("SET TIME ZONE 'America/New_York'");
  const {store,setTime} = controlled(db);
  const midnight = Date.parse('2026-10-24T21:00:00Z');
  for(let i=0;i<24;i++){
    setTime(midnight+i*3600000);
    assert.ok(await store.reserve(), 'UTC hour '+i);
  }
  setTime(midnight+24*3600000);
  assert.equal(await store.reserve(),null);
  const {rows} = await db.query("SELECT sum(reserved_usd) AS total FROM catalog_reservations WHERE local_day = DATE '2026-10-25'");
  assert.equal(Number(rows[0].total),0.48);
  setTime(midnight+23*3600000);
  assert.equal(await store.reserve({retryHour:'2026-10-25T20'}),null);
  setTime(midnight+25*3600000);
  assert.ok(await store.reserve());
});

test('one targeted UTC retry only for an unsuccessful original, billed against the same daily budget', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.query("SET TIME ZONE 'America/New_York'");
  const {store,setTime} = controlled(db);
  const retry = {retryHour:'2026-12-28T01'};
  setTime('2026-12-28T01:10:00Z');
  assert.equal(await store.reserve(retry),null);
  const first = await store.reserve();
  assert.ok(first);
  for (const retryHour of ['2026-12-28T03','2026-12-28T01:00Z','',true,null]) {
    assert.equal(await store.reserve({retryHour}),null);
  }
  const results = await Promise.all([store.reserve(retry),store.reserve(retry)]);
  assert.equal(results.filter(Boolean).length,1);
  const id = results.find(Boolean);
  assert.notEqual(id,first);
  const pages = {example:{observed_at:'2026-12-28T01:12:00Z',html:'second'}};
  assert.equal(await store.save(first,pages),false);
  assert.equal(await store.save(id,pages),true);
  assert.deepEqual(await store.read('example'),pages.example);
  assert.equal(await store.reserve(retry),null);
  assert.equal(await store.reserve(),null);
  const {rows} = await db.query('SELECT sum(reserved_usd) AS cost FROM catalog_reservations');
  assert.equal(Number(rows[0].cost),0.04);
  setTime('2026-12-28T02:05:00Z');
  assert.equal(await store.read('example'),null);
  assert.ok(await store.reserve());
  assert.equal(await store.reserve({retryHour:'2026-12-28T02'}),null);
  // Midnight in Famagusta opens the next local day's retry allowance.
  setTime('2026-12-28T22:15:00Z');
  assert.ok(await store.reserve());
  assert.ok(await store.reserve({retryHour:'2026-12-28T22'}));
});

test('a successful primary reservation never permits a retry', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const {store,setTime} = controlled(db);
  setTime('2026-12-28T01:10:00Z');
  const original = await store.reserve();
  const page = {observed_at:'2026-12-28T01:09:59Z',html:'success'};
  assert.ok(await store.save(original,{example:page}));
  assert.equal(await store.reserve({retryHour:'2026-12-28T01'}),null);
  assert.deepEqual(await store.read('example'),page);
});

test('only the current reservation can resume, without reopening finished runs or a previous hour',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const a=controlled(db),b=controlled(db);
  const at='2026-12-28T13:05:12Z';
  a.setTime(at);b.setTime(at);
  assert.equal(await a.store.current(),null);
  const id=await a.store.reserve();
  assert.equal(await a.store.attach(id,'KnownRun'),true);
  assert.equal(await b.store.attach(id,'OtherRun'),false);
  assert.deepEqual(await b.store.current(),{id,startedAt:new Date(at),runId:'KnownRun',finished:false,retry:false});
  await b.store.finish(id,'KnownRun');
  assert.equal((await a.store.current()).finished,true);
  assert.equal(await b.store.attach(id,'KnownRun'),false);
  b.setTime('2026-12-28T14:00:00Z');
  assert.equal(await b.store.current(),null);
});
