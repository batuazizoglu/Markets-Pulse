import {gunzipSync} from 'node:zlib';
import {sameTariffObservation, sha256} from './parser.js';
import {parseValidatedTariffPage} from './tariff-contract.js';
import {tariffSlotEvidence} from './tariff-slot-evidence.js';

function reject(reason) {
  const error = new Error('TARIFF_CONTRACT_ERROR: ' + reason + '. Son doğrulanmış veriler korundu.');
  error.code = 'TARIFF_CONTRACT_ERROR';
  throw error;
}

function groupByIdentity(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.identity_base)) groups.set(row.identity_base, []);
    groups.get(row.identity_base).push(row);
  }
  return groups;
}

function inventory(html, source, parsed) {
  const slots = tariffSlotEvidence(html, source);
  if (slots.length !== parsed.validation.candidate_count) reject('Tarife kart envanteri tutarsız');
  return groupByIdentity(parsed.cards.map((card, index) => {
    const slot = slots[parsed.cardIndexes[index]];
    return {...card, slot};
  }));
}

async function lastEvidence(db, source) {
  const {rows:[proof]} = await db.query(`SELECT s.scan_id, s.captured_at, s.html_gzip, s.page_hash, sc.page_hash AS scan_hash
    FROM snapshots s JOIN scans sc ON sc.id=s.scan_id AND sc.source_id=s.source_id
    WHERE s.source_id=$1 AND sc.status='ok'
    ORDER BY s.captured_at DESC, s.id DESC LIMIT 1`, [source.id]);
  if (!proof?.html_gzip) reject('Önceki tarife sayfasının kanıtı bulunamadı');
  let html;
  try {
    html = gunzipSync(proof.html_gzip, {maxOutputLength:32*1024*1024}).toString('utf8');
  } catch {
    reject('Önceki tarife sayfasının kanıtı okunamadı');
  }
  const parsed = parseValidatedTariffPage(html, source, {includeCardIndexes:true});
  if (proof.page_hash !== proof.scan_hash || sha256(parsed.relevantText) !== proof.page_hash)
    reject('Önceki tarife sayfasının özeti doğrulanamadı');
  return {scanId:proof.scan_id, capturedAt:proof.captured_at, groups:inventory(html, source, parsed)};
}

// Old versions may include the final CTA after the detail button. Never
// discard anything else, in particular a price, a benefit or an expiry.
const comparableText = raw => raw?.replace(/( \| Detayları Göster) \| (Hemen Başvur|Satın Al)$/u, '$1');

async function bindPriorSlots(db, source, identity, products, archive, current) {
  const prior = archive.groups.get(identity) || [];
  const unmatched = new Set(prior);
  const byOffer = new Map();
  if (prior.length !== products.length || new Set(current.map(c => c.product_hash)).size !== 1 ||
      new Set(current.map(c => c.raw_text)).size !== 1 ||
      new Set(current.map(c => c.slot.evidenceHash)).size !== 1)
    reject('Aynı adlı tekliflerin tümü tek bir koşul kümesine karşılık gelmiyor');
  for (const product of products) {
    // A committed price change can outlive a failed snapshot write. Never
    // recover a binding from an older page just because the price returned.
    if (!product.captured_at || product.captured_at > archive.capturedAt ||
        (+product.captured_at === +archive.capturedAt && BigInt(product.scan_id) > BigInt(archive.scanId)))
      reject('Tarife sayfasının kanıtı son teklif sürümünden eski');
    const matches = prior.filter(c => c.slot.title === c.name && c.name === product.current_name &&
      c.product_hash === product.product_hash && comparableText(c.raw_text) === comparableText(product.raw_text) &&
      sameTariffObservation(c, product));
    if (matches.length !== 1 || !unmatched.delete(matches[0]))
      reject('Tarihsel teklif tek bir kaynak kartına bağlanamadı');
    byOffer.set(matches[0].slot.offerId, product);
  }
  if (current.some(c => !byOffer.has(c.slot.offerId))) reject('Tarife kart kimlikleri değişti');
  for (const [offerId, product] of byOffer) {
    await db.query(`INSERT INTO tariff_slot_bindings(product_id,source_id,identity_base,offer_id,proof_scan_id)
      VALUES ($1,$2,$3,$4,$5)`, [product.id,source.id,identity,offerId,archive.scanId]);
  }
  return byOffer;
}

// Only restore variants whose active count would otherwise collapse. A single
// historical product remains a single product even if its markup is repeated.
export async function prepareTariffVariants(db, source, html, parsed, deduped) {
  const raw = groupByIdentity(parsed.cards), unique = groupByIdentity(deduped);
  const affected = new Set();
  for (const [key, rows] of raw) {
    if (rows.length > unique.get(key).length) affected.add(key);
  }
  const bindings = source.slug === 'diger-faturali' ? (await db.query(
    'SELECT * FROM tariff_slot_bindings WHERE source_id=$1', [source.id])).rows : [];
  const bound = groupByIdentity(bindings);
  for (const key of bound.keys()) affected.add(key);
  const reserved = new Map();
  if (!affected.size) return {cards:deduped, reserved};

  const products = groupByIdentity((await db.query(`SELECT p.id, p.identity_base, p.current_name,
      p.missing_count, v.* FROM products p
    LEFT JOIN LATERAL (
      SELECT scan_id, captured_at, product_hash, raw_text, data_gb, bonus_data_gb, local_tr_minutes, international_minutes,
        sms, validity_days, red_passport_days, price_try, extras_json
      FROM product_versions WHERE product_id=p.id
      ORDER BY captured_at DESC, id DESC LIMIT 1
    ) v ON TRUE WHERE p.source_id=$1 AND p.active AND p.identity_base=ANY($2::text[])
    FOR UPDATE OF p`, [source.id,[...affected]])).rows);
  let current, archive;
  const restored = new Map();
  for (const key of affected) {
    const active = products.get(key) || [], priorBindings = bound.get(key);
    if (!priorBindings && active.length <= unique.get(key).length) continue;
    if (source.slug !== 'diger-faturali' || active.length < 2 ||
        active.length !== raw.get(key)?.length || active.some(p => p.missing_count !== 0))
      reject('Aynı adlı tekliflerin ayrı kimlikleri doğrulanamadı');
    current ??= inventory(html, source, parsed);
    const group = current.get(key);
    let byOffer;
    if (priorBindings) {
      if (priorBindings.length !== active.length) reject('Kayıtlı tarife kartı sayısı uyuşmuyor');
      const byId = new Map(active.map(p => [String(p.id),p]));
      byOffer = new Map(priorBindings.map(b => [b.offer_id,byId.get(String(b.product_id))]));
    } else {
      archive ??= await lastEvidence(db, source);
      byOffer = await bindPriorSlots(db, source, key, active, archive, group);
    }
    for (const card of group) {
      const product = byOffer.get(card.slot.offerId);
      if (!product || card.slot.title !== card.name || product.current_name !== card.name)
        reject('Tarife kartı önceki teklif ile eşleşmiyor');
      restored.set(card.position, product.id);
    }
  }
  if (!restored.size) return {cards:deduped, reserved};
  const cards = [], seen = new Set();
  for (const card of parsed.cards) {
    const id = restored.get(card.position);
    if (id != null) reserved.set(cards.length, String(id));
    else if (seen.has(card.product_hash)) continue;
    seen.add(card.product_hash);
    cards.push({...card, position:cards.length});
  }
  return {cards, reserved};
}
