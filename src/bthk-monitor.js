import {createHash} from 'node:crypto';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {load} from 'cheerio';

const INDEX = 'https://www.bthk.org/pazar-verileri-sektorel-raporlar/';
const BASE = '2026-Q3';
const REPORT_PATH = '/Documents/raporlar/pazar-verileri-sektorel-raporlar/';
const PERIODS = ['Ocak – Mart', 'Nisan – Haziran', 'Temmuz – Eylül', 'Ekim – Aralık'];
const ORDINALS = ['birinci', 'ikinci', 'ucuncu', 'dorduncu'];
const MONTHS = ['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık'];
const KEY = /^20\d{2}-Q[1-4]$/;
const clean = s => s.normalize('NFKC').replace(/\s+/g,' ').trim();
const fold = s => clean(s).toLocaleLowerCase('tr-TR').normalize('NFD').replace(/\p{M}/gu,'').replaceAll('ı','i');
const integer = s => Number(s.replace(/[,.]/g,''));
const decimal = s => Number(s.replace(',','.'));
const fail = (message, status = 502) => Object.assign(new Error(message), {status});
const previousKey = key => key.endsWith('1') ? `${Number(key.slice(0,4))-1}-Q4` : `${key.slice(0,-1)}${Number(key.at(-1))-1}`;

function official(url, pdf) {
  return url.origin === 'https://www.bthk.org' && !url.username && !url.password &&
    (pdf ? url.pathname.startsWith(REPORT_PATH) && /\.pdf$/i.test(url.pathname)
         : url.pathname.replace(/\/$/,'') === '/pazar-verileri-sektorel-raporlar');
}

function discover(html) {
  const links = new Map(), $ = load(html);
  for (const a of $('a[href]').toArray()) {
    let url;
    try { url = new URL($(a).attr('href'), INDEX); } catch { continue; }
    if (!official(url, true)) continue;
    url.hash = '';
    const filename = decodeURIComponent(url.pathname.split('/').pop());
    const fromFile = filename.match(/\b(20\d{2})[\s_-]*Q([1-4])\b/i);
    const fromText = fold($(a).text()).match(/(20\d{2})\s*[-–—]\s*([1-4])\.?\s*ceyrek/);
    const keyOf = m => m && `${m[1]}-Q${m[2]}`;
    const key = keyOf(fromFile || fromText);
    if (!key || key < BASE) continue;
    if ((fromText && keyOf(fromText) !== key) || (links.has(key) && links.get(key) !== url.href)) {
      throw fail('BTHK dizininde aynı dönem için çelişkili bağlantılar var.');
    }
    links.set(key, url.href);
  }
  if (![...links.keys()].some(key => key >= BASE)) throw fail('BTHK dizininde güncel rapor bağlantısı doğrulanamadı.');
  return links;
}

async function download(href, fetchImpl, pdf, validators = {}) {
  const cap = pdf ? 32 * 1024 * 1024 : 2 * 1024 * 1024;
  const signal = AbortSignal.timeout(pdf ? 30000 : 12000);
  let url = new URL(href);
  for (let hop = 0; hop <= 2; hop++) {
    if (!official(url, pdf)) throw fail('BTHK bağlantısı izin verilen adres dışında.');
    const res = await fetchImpl(url.href, {redirect:'manual', signal, headers:validators});
    if (res.status !== 200 || !res.body || Number(res.headers.get('content-length')) > cap) {
      await res.body?.cancel();
      if (res.status === 304 && Object.keys(validators).length) return null;
      if ([301,302,303,307,308].includes(res.status) && res.headers.get('location')) {
        url = new URL(res.headers.get('location'), url);
        continue;
      }
      throw fail('BTHK yanıtı okunamadı veya boyut sınırını aştı.');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      length += chunk.byteLength;
      if (length > cap) throw fail('BTHK yanıtı boyut sınırını aştı.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (pdf && !bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) throw fail('BTHK bağlantısı PDF döndürmedi.');
    return {bytes, etag:res.headers.get('etag'), modified:res.headers.get('last-modified')};
  }
  throw fail('BTHK yönlendirme sınırı aşıldı.');
}

// Parse in a disposable worker. A malformed PDF must not monopolize the HTTP process.
async function pdfPages(bytes) {
  const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data:new Uint8Array(bytes), isEvalSupported:false, disableFontFace:true, useSystemFonts:false,
    disableAutoFetch:true, disableStream:true, disableRange:true, stopAtErrors:true, verbosity:0
  });
  const result = [];
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 100) throw fail('BTHK sayfa sınırı aşıldı.');
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const {items} = await page.getTextContent();
      const text = items.map(item => item.str).join(' ');
      if (text.length > 30000) throw fail('BTHK metin sınırı aşıldı.');
      result.push(text);
      page.cleanup();
    }
    return result;
  } finally { await task.destroy(); }
}

if (workerData?.task === 'bthk-pdf') {
  pdfPages(workerData.bytes).then(pages => parentPort.postMessage(pages)).catch(() => parentPort.postMessage(null));
}

function extractPdf(bytes) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData:{task:'bthk-pdf',bytes}, resourceLimits:{maxOldGenerationSizeMb:256}, execArgv:[]
    });
    const timer = setTimeout(() => worker.terminate(), 30000);
    worker.once('message', pages => {
      if (pages) resolve(pages);
      worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', () => { clearTimeout(timer); reject(fail('PDF metni okunamadı.')); });
  });
}

function extractIsp(page) {
  // Figure 44 reads left, then right for each row. Reject switched columns,
  // truncated lists and repeated labels instead of inventing missing shares.
  const table = page.split(/Abone\s*\(%\)\s*Haberleşme Sağlayıcı Gelir\s*\(%\)/iu)[1];
  if (!table) throw fail('İSS sütunları belirlenemedi.');
  const columns = [{},{}];
  const pattern = /\s*([\p{L}][\p{L}\d .&'-]{0,48}?)\s+(\d{1,3}(?:[.,]\d)?)\s*%/uy;
  for (let i=0; i<22; i++) {
    const row = pattern.exec(table);
    const column = columns[i%2];
    if (!row || Object.hasOwn(column,row[1]) || (i >= 20) !== (row[1] === 'Diğer')) {
      throw fail('İSS satırları belirlenemedi.');
    }
    column[row[1]] = decimal(row[2]);
  }
  return columns;
}

function count(value) {
  if (!/^(?:\d{1,3}(?:[,.]\d{3})+|\d+)$/.test(value)) throw fail('Geçersiz adet.');
  return integer(value);
}

// Two optional indicators can be absent or inconsistent in a booklet. In particular
// the 2026-Q2 transfer narrative reports different gains and losses.
function netTransfers(ports, total) {
  const pairs = [...ports.matchAll(/(turkcell|telsim) yaklasik ([\d.,]+) abone (kazan|kayb)/g)];
  if (pairs.length !== 2) return null;
  const [a,b] = pairs;
  if (a[1] === b[1] || a[3] === b[3] || a[2] !== b[2]) return null;
  const cell = a[1] === 'turkcell' ? a : b;
  const net = count(cell[2]);
  return net <= total ? (cell[3] === 'kazan' ? net : -net) : null;
}

function postpaidMix(pages, report) {
  const matches = pages.flatMap((s, i) => {
    const m = s.match(/en fazla faturali aboneye k\.\s*k\.\s*turkcell.{1,55}abonelerinin %\s*([\d.,]+).{1,95}faturali abonelerden.{1,80}turkcell.{1,8}%\s*([\d.,]+) ile telsim/);
    return m ? [{page:i+1, values:m.slice(1).map(decimal)}] : [];
  });
  if (matches.length !== 1 || matches[0].values.some(n=>!Number.isFinite(n)||n<0||n>100)) return null;
  report.pages.mix = matches[0].page;
  return matches[0].values;
}

function readQuarter(pages, key, url) {
  const year = Number(key.slice(0,4)), q = Number(key.at(-1)), ordinal = ORDINALS[q-1];
  const text = pages.map(clean);
  const normalized = text.map(fold);
  const cover = normalized[0].match(/3 aylik veriler raporu\s*(20\d\d)\s*[-–—]\s*([1-4])\.\s*ceyrek.*?yayin tarihi\s*:?\s*([a-z]+)\s*(20\d\d)/);
  const month = MONTHS.find(m => fold(m) === cover?.[3]);
  if (!month || `${cover[1]}-Q${cover[2]}` !== key || Number(cover[4]) !== year + Number(q === 4)) {
    throw fail('BTHK kapak dönemi doğrulanamadı.');
  }
  const report = {key, year, id:`Q${q}`, period:PERIODS[q-1], published:`${month} ${cover[4]}`, publishedYear:Number(cover[4]), url, pages:{}, insights:[]};
  const pageFor = (name, pattern) => {
    const matches = normalized.flatMap((s,i) => pattern.test(s) ? [i] : []);
    if (matches.length !== 1) throw fail(`Rapor bölümü bulunamadı veya yineleniyor (${name}).`);
    report.pages[name] = matches[0]+1;
    return normalized[matches[0]];
  };
  const mobile = pageFor('mobile', /mobil abone dagilimi.*kayitli abonenin.*aktif abonenin/);
  const readPair = label => {
    const m = mobile.match(new RegExp(`([\\d.,]+) ${label} abonenin ([\\d.,]+) tanesi k\\.\\s*k\\.\\s*turkcell.{1,300}?${label} abonelerin ([\\d.,]+) tanesi (?:ise )?telsim`));
    const [total, first, second] = m.slice(1).map(count);
    if (total !== first + second) throw fail('Mobil abone toplamı tutarsız.');
    return [first,second];
  };
  report.active = readPair('aktif');
  report.registered = readPair('kayitli');
  const arpu = pageFor('arpu', /turkcell icin aylik kullanici basina ortalama gelir/);
  const monthly = arpu.match(/turkcell icin aylik kullanici basina ortalama gelir (\d+[.,]\d{1,2})\s*(?:₺|tl)? ve telsim icin (\d+[.,]\d{1,2})\b/);
  report.arpu = monthly.slice(1).map(decimal);
  const loss = pageFor('loss', /turkcell ve telsim.{1,5} abone kayip oranlari faturali/);
  const churn = loss.match(/faturali hatlarda sirasiyla %\s*([\d.,]+) ve %\s*([\d.,]+) on odemeli hatlarda (?:ise )?sirasiyla %\s*([\d.,]+) ve %\s*([\d.,]+) olarak/);
  report.postpaidLoss = churn.slice(1,3).map(decimal);
  report.prepaidLoss = churn.slice(3).map(decimal);
  const ports = pageFor('ports', /mobil numara tasima sayisi bir onceki/);
  report.ports = count(ports.match(/mobil numara tasima sayisi bir onceki.{1,100}? ve ([\d.,]+) olarak gerceklesmistir/)[1]);
  report.netPorts = netTransfers(ports,report.ports);
  report.postpaidMix = postpaidMix(normalized,report);
  const sales = pageFor('mobileSales', /mobil gelirler.*net satis gelirleri.*toplam gelir/);
  const salesPair = sales.match(/toplam gelir ([\d.,]+) ([\d.,]+) /);
  report.mobileSales = count(salesPair[1]);
  report.previousMobileSales = count(salesPair[2]);
  const broadband = pageFor('ispSales', /internet servis saglayiciligina iliskin toplam gelir yaklasik/);
  report.ispSales = count(broadband.match(/internet servis saglayiciligina iliskin toplam gelir yaklasik ([\d.,]+) /)[1]);
  pageFor('isp', /internet servis saglayici pazar paylari.*abone.*gelir/);
  [report.subscribers,report.revenue] = extractIsp(text[report.pages.isp-1]);
  for (const body of [mobile,arpu,ports,loss,broadband]) {
    if (!body.includes(String(year)) || !body.includes(ordinal)) throw fail('Dönem uyumsuz.');
  }
  const [lastYear,lastQuarter] = previousKey(key).split('-Q');
  if (!new RegExp(`${year}\\s*-\\s*${q}\\s+${lastYear}\\s*-\\s*${lastQuarter}\\b`).test(sales)) {
    throw fail('Gelir dönemi uyumsuz.');
  }
  return report;
}

function validate(report, prior) {
  if (!report) return ['PDF içeriği veya dönem toplamları doğrulanamadı.'];
  if (!prior || (prior.key || BASE) !== previousKey(report.key)) return ['Önceki çeyrek onaylanmadı.'];
  const issues = [];
  const positive = n => Number.isSafeInteger(n) && n > 0;
  if (![...report.active,...report.registered, report.mobileSales, report.ispSales].every(positive) ||
      !Number.isSafeInteger(report.ports) || report.ports < 0 ||
      report.active.some((n,i)=>n>report.registered[i]) ||
      report.arpu.some(n=>!Number.isFinite(n) || n<=0) ||
      [...report.prepaidLoss,...report.postpaidLoss].some(n=>!Number.isFinite(n)||n<0||n>100)) {
    issues.push('Mobil abone, gelir veya kayıp değerleri tutarsız.');
  }
  if (report.previousMobileSales !== prior.mobileSales) issues.push('Önceki çeyreğin mobil geliri ile tablo uyuşmuyor.');
  for (const column of [report.subscribers,report.revenue]) {
    const v = Object.values(column);
    if (v.length!==11 || v.some((n,i)=>!Number.isFinite(n)||n<0||n>100||(i>0&&i<10&&n>v[i-1])) ||
        Math.abs(v.reduce((a,b)=>a+b,0)-100)>.55) {
      issues.push('İSS sıralaması veya payların toplamı doğrulanamadı.');
      break;
    }
  }
  const previous = [...prior.active, ...prior.registered, ...prior.arpu, prior.mobileSales, prior.ispSales];
  if ([...report.active, ...report.registered, ...report.arpu, report.mobileSales, report.ispSales]
    .some((v,i)=>!Number.isFinite(previous[i]) || previous[i]<=0 || v/previous[i]<.5 || v/previous[i]>2)) {
    issues.push('Önceki çeyreğe göre olağandışı değişim saptandı.');
  }
  return issues;
}

async function ensureBthkSchema(pool) {
  // json (not jsonb) preserves the order of the two published ISP rankings.
  await pool.query(`CREATE TABLE IF NOT EXISTS bthk_reports (
    revision BIGSERIAL PRIMARY KEY,
    quarter TEXT NOT NULL, url TEXT NOT NULL, pdf_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('invalid','pending','approved')),
    report JSON, issues JSON NOT NULL, etag TEXT, modified TEXT,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at TIMESTAMPTZ, approved_by TEXT,
    CHECK (status='invalid' OR report IS NOT NULL),
    CHECK (status<>'approved' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL))
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS bthk_quarter_history ON bthk_reports (quarter,revision DESC)');
}

// Serialize the small compare-and-append transaction, never network or PDF work.
async function locked(pool, callback) {
  const run = async db => {
    await db.query('LOCK TABLE bthk_reports IN SHARE ROW EXCLUSIVE MODE');
    return callback(db);
  };
  if (pool.transaction) return pool.transaction(run);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

function item(row) {
  return {
    key:row.quarter, status:row.status, hash:row.pdf_hash, url:row.url,
    report:row.report, issues:row.issues, checkedAt:row.checked_at, approvedAt:row.approved_at
  };
}

async function listBthkReports(pool,{admin=false}={}) {
  const rows = (await pool.query(`SELECT * FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY quarter ORDER BY revision DESC) AS latest,
      ROW_NUMBER() OVER (PARTITION BY quarter,status ORDER BY revision DESC) AS per_status
    FROM bthk_reports
  ) t WHERE (status='approved' AND per_status=1) OR ($1 AND latest=1)
    ORDER BY quarter DESC,revision DESC`,[admin])).rows;
  return rows.map(item);
}

async function latest(db,key) {
  return (await db.query('SELECT * FROM bthk_reports WHERE quarter=$1 ORDER BY revision DESC LIMIT 1',[key])).rows[0];
}

async function predecessor(db,key,prior) {
  const previous = previousKey(key);
  if (previous === BASE) return prior;
  const row = await latest(db,previous);
  return row?.status === 'approved' ? row.report : null;
}

async function stage(pool, record, prior) {
  const {key,url,observed,hash,report,etag,modified} = record;
  return locked(pool,async db => {
    const row = await latest(db,key);
    // A faster concurrent check may already have published a newer version.
    if (row?.revision !== observed?.revision) return null;
    const issues = record.withdrawn ? ['Rapor bağlantısı güncel BTHK dizininden kaldırıldı.'] :
      validate(report,await predecessor(db,key,prior));
    const status = issues.length ? 'invalid' : 'pending';
    if (row?.pdf_hash === hash && row.url === url &&
        (row.status === 'approved' || (row.status === status && JSON.stringify(row.issues)===JSON.stringify(issues)))) {
      await db.query('UPDATE bthk_reports SET checked_at=NOW(),etag=$2,modified=$3 WHERE revision=$1',[row.revision,etag,modified]);
      return null;
    }
    const result = await db.query(`INSERT INTO bthk_reports
      (quarter,url,pdf_hash,status,report,issues,etag,modified)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [key,url,hash,status,report ? JSON.stringify(report) : null,JSON.stringify(issues),etag,modified]);
    return item(result.rows[0]);
  });
}

async function checkBthkReports(pool,{prior, fetchImpl=fetch, extractPages=extractPdf}={}) {
  if (!prior || (prior.key && prior.key !== BASE)) throw fail('BTHK başlangıç dönemi eksik.',400);
  const index = await download(INDEX,fetchImpl,false);
  const links = discover(index.bytes.toString('utf8'));
  const current = (await pool.query(`SELECT MAX(quarter) AS key FROM bthk_reports WHERE status='approved'`)).rows[0].key || BASE;
  const result = {checked:0, staged:[], unchanged:0};
  const pending = (await pool.query(`SELECT * FROM (
    SELECT DISTINCT ON (quarter) * FROM bthk_reports ORDER BY quarter, revision DESC
  ) r WHERE status='pending'`)).rows;
  for (const observed of pending) {
    if (links.has(observed.quarter)) continue;
    const removed = await stage(pool,{observed,key:observed.quarter,url:observed.url,hash:observed.pdf_hash,
      report:null,withdrawn:true,etag:null,modified:null},prior);
    if (removed) result.staged.push(removed);
  }
  if (!links.has(current)) throw fail('Son doğrulanmış BTHK dönemi dizinde bulunamadı.');
  // A correction to the most recent report and the next unpublished quarter
  // are the only possible candidates. Never download the historical series.
  const next = [...links.keys()].filter(k=>k>current).sort()[0];
  const candidates = [current, next].filter(key=>key && key>BASE);
  for (const key of candidates) {
    const url = links.get(key);
    const observed = await latest(pool,key);
    const validators = {};
    if (observed?.url === url && observed.status !== 'invalid') {
      if (observed.etag) validators['If-None-Match'] = observed.etag;
      else if (observed.modified) validators['If-Modified-Since'] = observed.modified;
    }
    const pdf = await download(url,fetchImpl,true,validators);
    result.checked++;
    if (!pdf) {
      await pool.query('UPDATE bthk_reports SET checked_at=NOW() WHERE revision=$1',[observed.revision]);
      result.unchanged++;
      continue;
    }
    const hash = createHash('sha256').update(pdf.bytes).digest('hex');
    let report = null;
    if (observed?.pdf_hash===hash && observed.url===url && observed.status!=='invalid') report = observed.report;
    else {
      try { report = readQuarter(await extractPages(pdf.bytes),key,url); }
      catch { /* Invalid editions cannot replace the last approved publication. */ }
    }
    const row = await stage(pool,{key,url,hash,report,observed,etag:pdf.etag,modified:pdf.modified},prior);
    if (row) result.staged.push(row);
    else result.unchanged++;
  }
  return result;
}

async function approveBthkReport(pool,key,{hash,actor,prior}={}) {
  if (!KEY.test(key) || key<=BASE || !/^[a-f0-9]{64}$/.test(hash) || !String(actor??'').trim()) {
    throw fail('Dönem, PDF özeti ve onaylayan kimliği zorunludur.',400);
  }
  return locked(pool,async db => {
    const row = await latest(db,key);
    if (!row || row.status !== 'pending' || row.pdf_hash !== hash ||
        validate(row.report,await predecessor(db,key,prior)).length) {
      throw fail('Bu sürüm onaylanamıyor. Listeyi yenileyin ve verileri kontrol edin.',409);
    }
    const result = await db.query(`UPDATE bthk_reports SET status='approved',approved_at=NOW(),approved_by=$2
      WHERE revision=$1 RETURNING *`,[row.revision,String(actor)]);
    return item(result.rows[0]);
  });
}

export {ensureBthkSchema, checkBthkReports, listBthkReports, approveBthkReport};
