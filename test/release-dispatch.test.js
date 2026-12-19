import {after, before, beforeEach, test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {SCHEMA_SQL} from '../src/schema.js';
import {RELEASE_KEY, releaseStatus, runReleaseDispatch} from '../src/release-report.js';

const due = Date.parse('2026-12-20T12:00:00+02:00');
const scope = 'prod-test';
const content = {subject:'Test', htmlContent:'<p>test</p>', textContent:'test'};
let db;
before(async () => {
  db = new PGlite();
  await db.exec(SCHEMA_SQL);
});
after(async () => db?.close());
beforeEach(async () => {
  await db.exec('TRUNCATE release_reports, app_users, report_runs RESTART IDENTITY CASCADE');
  await db.query(`INSERT INTO release_reports
    (report_key,source_eml,media_id,created_by,scheduled_at,scheduled_by,scope)
    VALUES ($1,'synthetic','test-token',1,$2,1,$3)`, [RELEASE_KEY,new Date(due).toISOString(),scope]);
});

async function user(email, {role='standard', active=true, deleted=false}={}) {
  await db.query(`INSERT INTO app_users(first_name,last_name,email,username,password_hash,role,active,deleted_at)
    VALUES ('Test','User',$1,$1,'synthetic',$2,$3,CASE WHEN $4 THEN NOW() END)`,
    [email,role,active,deleted]);
}

function harness(onSend) {
  const calls = [];
  async function sendEmail(pool, message) {
    calls.push(message);
    if (onSend) await onSend(message.recipientEmails?.[0]);
    return {message_id:'fake-'+calls.length, recipient_count:1};
  }
  return {
    calls,
    tick: (at=due, deployment=scope) => runReleaseDispatch(db, {
      now:()=>at, scope:deployment, sendEmail, render:()=>({...content})
    }),
    status: (at=due) => releaseStatus(db, {now:()=>at, scope, configured:true})
  };
}

test('only the configured production scope can dispatch, never before the scheduled instant', async () => {
  const h = harness();
  await user('admin@example.test', {role:'admin'});
  await h.tick(due-1);
  assert.equal((await h.status(due-1)).status,'scheduled');
  await h.tick(due,'preview');
  await h.tick(due,null);
  assert.equal(h.calls.length,0);
  await h.tick();
  assert.deepEqual(h.calls.map(m=>m.recipientEmails),[['admin@example.test']]);
});

test('a late first wake-up expires without sending or repeating the report next year', async () => {
  const h = harness();
  await user('reader@example.test');
  const late = due + 11*60_000;
  await h.tick(late);
  assert.equal((await h.status(late)).status,'expired');
  await h.tick(Date.parse('2027-12-20T12:00:00+02:00'));
  assert.equal(h.calls.length,0);
});

test('concurrent ticks and a restart send the approved report individually, once per active user', async () => {
  const h = harness();
  await user('admin@example.test',{role:'admin'});
  await user('reader@example.test');
  await user('inactive@example.test',{active:false});
  await user('deleted@example.test',{deleted:true});
  await Promise.all([h.tick(),h.tick()]);
  assert.deepEqual(h.calls.map(m=>m.recipientEmails).sort(),[['admin@example.test'],['reader@example.test']]);
  for (const {subject,htmlContent,textContent} of h.calls)
    assert.deepEqual({subject,htmlContent,textContent},content);
  await user('late@example.test');
  const restarted = harness();
  await restarted.tick(due+60_000);
  assert.equal(restarted.calls.length,0);
  const status = await restarted.status(due+60_000);
  assert.equal(status.status,'accepted');
  assert.equal(status.total,2);
  assert.equal(status.accepted,2);
  assert.equal(status.pending,0);
  assert.doesNotMatch(JSON.stringify(status),/@example|test-token|synthetic/);
  const {rows} = await db.query('SELECT recipients,meta_json FROM report_runs');
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0].recipients,['2 kişi']);
  assert.doesNotMatch(JSON.stringify(rows),/@example|test-token|synthetic/);
});

test('rechecks each frozen account before transport and skips changed addresses, inactive and deleted users', async () => {
  for (const name of ['first','changed','disabled','removed','last']) await user(name+'@example.test');
  const h = harness(async email => {
    if (email!=='first@example.test') return;
    await db.query("UPDATE app_users SET email='replacement@example.test' WHERE email='changed@example.test'");
    await db.query("UPDATE app_users SET active=FALSE WHERE email='disabled@example.test'");
    await db.query("UPDATE app_users SET deleted_at=NOW() WHERE email='removed@example.test'");
    await user('newcomer@example.test');
  });
  await h.tick();
  assert.deepEqual(h.calls.map(m=>m.recipientEmails),[['first@example.test'],['last@example.test']]);
  const status = await h.status();
  assert.equal(status.status,'partial');
  assert.equal(status.total,5);
  assert.equal(status.accepted,2);
  assert.equal(status.skipped,3);
});

test('a stale in-flight claim is never sent again, even if a worker disappeared before saving its receipt', async () => {
  await user('reader@example.test');
  await db.query('UPDATE release_reports SET started_at=scheduled_at WHERE report_key=$1',[RELEASE_KEY]);
  await db.query(`INSERT INTO release_report_deliveries(report_key,user_id,address_digest,state,claimed_at)
    VALUES ($1,1,'opaque','sending',$2)`,[RELEASE_KEY,new Date(due)]);
  const h = harness();
  await h.tick(due+60_000);
  assert.equal((await h.status(due+60_000)).status,'sending');
  await h.tick(due+240_000);
  const status = await h.status(due+240_000);
  assert.equal(h.calls.length,0);
  assert.equal(status.unknown,1);
  assert.equal(status.pending,0);
  assert.equal(status.status,'partial');
});

test('empty active user list never calls the transport or falls back to default recipients', async () => {
  const h = harness();
  await user('inactive@example.test',{active:false});
  await user('deleted@example.test',{deleted:true});
  await h.tick();
  const status = await h.status();
  assert.equal(status.status,'empty');
  assert.equal(status.total,0);
  assert.equal(h.calls.length,0);
});

test('normalizes and deduplicates legacy emails and excludes malformed and multi-address entries', async () => {
  const h = harness();
  await user('  READER@example.test ');
  await user('reader@example.test');
  await user('  OTHER@example.test  ');
  await user('bad@example.test,extra@example.test');
  await user('invalid');
  await user('bad@example.test\r\nBcc: extra@example.test');
  await h.tick();
  assert.deepEqual(h.calls.map(m=>m.recipientEmails).sort(),[['other@example.test'],['reader@example.test']]);
  assert.equal((await h.status()).accepted,2);
});

test('provider rejection and ambiguous connection failure stay distinct and neither is replayed', async () => {
  const h = harness(email => {
    if (email==='bad@example.test') throw Object.assign(new Error('Rejected '+email),{httpStatus:400,code:'BREVO_API_ERROR'});
    if (email==='timeout@example.test') throw Object.assign(new Error('Network error for '+email),{code:'BREVO_API_CONNECTION_ERROR'});
  });
  for (const email of ['bad@example.test','timeout@example.test','ok@example.test']) await user(email);
  await h.tick();
  await h.tick(due+60_000);
  assert.equal(h.calls.length,3);
  const status = await h.status(due+60_000);
  assert.equal(status.status,'partial');
  assert.equal(status.accepted,1);
  assert.equal(status.failed,1);
  assert.equal(status.unknown,1);
  assert.equal(status.pending,0);
  assert.doesNotMatch(JSON.stringify(status),/@example|test-token|synthetic|Network error|Rejected/);
});

test('after expiry a started batch reconciles stale claims and closes once without mailing late', async () => {
  await db.query('UPDATE release_reports SET started_at=scheduled_at WHERE report_key=$1',[RELEASE_KEY]);
  await db.query(`INSERT INTO release_report_deliveries(report_key,user_id,address_digest,state,claimed_at) VALUES
    ($1,1,'opaque-1','accepted',$2),($1,2,'opaque-2','sending',$2),($1,3,'opaque-3','pending',NULL)`,
    [RELEASE_KEY,new Date(due+590_000)]);
  const h=harness();
  await h.tick(due+600_000);
  const grace=await h.status(due+600_000);
  assert.equal(grace.skipped,1);
  assert.equal(grace.pending,1);
  assert.equal(grace.unknown,0);
  assert.equal((await db.query('SELECT count(*)::int n FROM report_runs')).rows[0].n,0);
  const late=due+800_000;
  await Promise.all([h.tick(late),h.tick(late)]);
  await h.tick(late+60_000);
  const result=await h.status(late);
  assert.equal(result.status,'partial');
  assert.equal(result.accepted,1);
  assert.equal(result.unknown,1);
  assert.equal(result.skipped,1);
  assert.equal(result.pending,0);
  assert.equal(h.calls.length,0);
  const {rows}=await db.query('SELECT delivery_status,meta_json FROM report_runs');
  assert.equal(rows.length,1);
  assert.equal(rows[0].delivery_status,'partial');
  assert.equal(rows[0].meta_json.unknown,1);
  assert.equal(rows[0].meta_json.skipped,1);
});
