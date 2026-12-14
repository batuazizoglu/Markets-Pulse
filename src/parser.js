import * as cheerio from 'cheerio';
import crypto from 'crypto';

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

const tariffSectionHeadings = new Set([
  'Numara Taşıma Teklifleri', 'Yeni Müşteri Alımı Teklifleri', 'Faturalı Hatta Geçiş Teklifleri'
].map(value => value.toLocaleLowerCase('tr-TR')));
const comparisonRawText = Symbol('comparisonRawText');
function isTariffSectionHeading(value) {
  return typeof value === 'string' && tariffSectionHeadings.has(value.trim().toLocaleLowerCase('tr-TR'));
}
export function stripTariffSectionHeadings(extras) {
  return extras.filter(value => !isTariffSectionHeading(value));
}

export function extractRelevantText(html, pageName) {
  const $ = cheerio.load(html);
  $('script,style,noscript,svg').remove();

  // Cheerio's body.text() concatenates adjacent block elements on the
  // current Telsim/Next.js markup. Add explicit separators before reading
  // text so product name, allowance, benefit and price remain distinct.
  $('br').replaceWith('\n');
  $('div,section,article,li,p,h1,h2,h3,h4,h5,h6,button,a,td,th,tr').each((_, el) => {
    $(el).append('\n');
  });

  let text = $('body').text()
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map(x => x.replace(/\s+/g, ' ').trim().replace(/^#+\s*/, ''))
    .filter(Boolean)
    .join('\n');

  // On Telsim pages the main tariff payload currently appears in the HTML
  // after an early footer/copyright block. Keep that portion when present.
  const copyrightIdx = text.lastIndexOf('© 2026 KKTC Telsim');
  if (copyrightIdx >= 0) text = text.slice(copyrightIdx);

  // Prefer an exact logical line match, but don't fail the scan if the page
  // wrapper changes — parseCards can still identify the tariff cards below.
  const lines = text.split('\n');
  const pageLine = lines.findIndex(x => x.toLocaleLowerCase('tr-TR') === pageName.toLocaleLowerCase('tr-TR'));
  if (pageLine >= 0) text = lines.slice(pageLine + 1).join('\n');

  return text;
}

export function parseCards(text) {
  const lines = text.split('\n').map(x => x.trim()).filter(Boolean);
  const starts = [];

  for (let i = 1; i < lines.length; i++) {
    if (/^\d+(?:[.,]\d+)?\s*(?:GB|MB)(?:\s*\([^)]*\))?$/i.test(lines[i])) {
      // Normally the product name is immediately above the main allowance.
      // Walk back a few logical rows to survive harmless wrapper text.
      for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
        // Red Junior is both a navigation category and an actual tariff name.
        // Only accept the category label when its allowance is directly below
        // it, otherwise its benefits can spill into the preceding Uni card.
        if (isLikelyName(lines[j]) || (j === i - 1 && isRedJuniorName(lines[j]))) {
          starts.push(j);
          break;
        }
      }
    }
  }

  const uniqueStarts = [...new Set(starts)].sort((a, b) => a - b);
  const cards = [];
  for (let x = 0; x < uniqueStarts.length; x++) {
    const start = uniqueStarts[x];
    const end = x + 1 < uniqueStarts.length ? uniqueStarts[x + 1] : Math.min(lines.length, start + 60);
    let chunk = lines.slice(start, end);
    // A section heading/footer belongs to the page, not the preceding card.
    // Detail and purchase controls end the observed card fields. Inactive
    // offers still have a detail control even when no purchase CTA exists.
    const boundary = chunk.findIndex((line, index) => index > 0 &&
      (/^(Detayları Göster|Hemen Başvur|Satın Al)$/i.test(line) || isTariffSectionHeading(line)));
    if (boundary >= 0) chunk = chunk.slice(0, boundary + (isTariffSectionHeading(chunk[boundary]) ? 0 : 1));
    const card = parseCard(chunk, cards.length);
    if (card && card.price_try != null && card.data_gb != null) cards.push(card);
  }
  return cards;
}

function isLikelyName(s) {
  if (!s || s.length < 3 || s.length > 140) return false;
  if (isTariffSectionHeading(s)) return false;
  if (/^(Faturalı|Faturasız|Tümü|Dijitale Özel Paketler|Super Databol|Super World|Askerfone|Diğer Faturasız Paketler|Super Red|Super Simple|Super Cool|Red Junior|Super65|Asker'e Özel|PGM Çalışanlarına Özel|Kamu Çalışanlarına Özel|Sağlık Çalışanlarına Özel|Engelleri Aşan Tarifesi)$/i.test(s)) return false;
  if (/^\+/.test(s) || /^\d+(?:[.,]\d+)?\s*(GB|MB|DK|SMS)(?:\s*\([^)]*\))?$/i.test(s)) return false;
  if (/^(Detayları Göster|Hemen Başvur|Satın Al|₺|\/ ay)$/i.test(s)) return false;
  if (/^(Aşım Yok|Fatura Aşımı Yok|Sınırsız|Happy Avantajlar)$/i.test(s)) return false;
  return /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(s);
}

function isRedJuniorName(name) {
  return /^Red Junior$/i.test(name || '');
}

function parseCard(lines, position) {
  const name = lines[0];
  const raw = lines.join(' | ');
  const data = firstNumber(raw, /(?:^|\|)\s*(\d+(?:[.,]\d+)?)\s*GB\b/i);
  const bonus = firstNumber(raw, /\+\s*(\d+(?:[.,]\d+)?)\s*GB\b/i);
  const price = findPrice(lines);
  const sms = firstInt(raw, /(\d[\d.]*)\s*SMS\b/i);
  const redPassport = firstInt(raw, /(\d+)\s*Gün\s*Ücretsiz\s*Red\s*Pasaport/i);
  const validity = redPassport != null ? firstInt(raw.replace(/\d+\s*Gün\s*Ücretsiz\s*Red\s*Pasaport/ig, ''), /(\d+)\s*Gün(?:lük)?\b/i)
                                    : firstInt(raw, /(\d+)\s*Gün(?:lük)?\b/i);

  let local = firstInt(raw, /(\d[\d.]*)\s*DK\s*(?:Ada\s*İçi\s*(?:&|\+|ve)?\s*(?:TR|Türkiye)|Her\s*Yöne|TR\b)/i);
  if (local == null && /Ada içi Sınırsız/i.test(raw)) {
    local = firstInt(raw, /(\d[\d.]*)\s*DK\s*TR\b/i);
  }
  if (local == null) local = firstInt(raw, /(\d[\d.]*)\s*DK\b/i);

  const intl = firstInt(raw, /(\d[\d.]*)\s*DK\s*(?:Uluslararası|23\s*VF\s*Ülke)/i);
  // "Taşıma" contains "aşım": require a word start for the overflow benefit.
  const extras = withCommercialTerms(stripTariffSectionHeadings(lines.filter(x =>
    /Özgür Pass|Sınırsız|Happy|Red Pasaport|yeni faturasız|Taahhüt|yaş|Grup İçi|FreeZone|sonlanmıştır|Havaliman|e-SİM|e-SIM/i.test(x)
    || /(?<!\p{L})aşım/iu.test(x))), lines);

  const canonical = {
    name,
    data_gb: data,
    bonus_data_gb: bonus,
    local_tr_minutes: local,
    international_minutes: intl,
    sms,
    validity_days: validity,
    red_passport_days: redPassport,
    price_try: price,
    extras
  };

  return {
    identity_base: normalizeIdentity(name),
    position,
    name,
    data_gb: data,
    bonus_data_gb: bonus,
    local_tr_minutes: local,
    international_minutes: intl,
    sms,
    validity_days: validity,
    red_passport_days: redPassport,
    price_try: price,
    extras_json: extras,
    raw_text: raw,
    product_hash: sha256(JSON.stringify(canonical))
  };
}

function pricePhases(text) {
  const labels = {ilk:'İlk',ikinci:'İkinci',sonraki:'Sonraki',son:'Son'};
  const pattern = /\b(ilk|ikinci|sonraki|son)\s+(\d+)\s*ay\s*:?\s*(?:₺\s*(\d+(?:[.,]\d+)*(?:\s+\d{3})*(?:,\d{1,2})?)|(\d+(?:[.,]\d+)*(?:\s+\d{3})*(?:,\d{1,2})?)\s*(?:tl\b|₺))/g;
  const phases = [];
  for (const match of text.toLocaleLowerCase('tr-TR').matchAll(pattern)) {
    let amount = (match[3] || match[4]).replace(/\s/g, '');
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(amount)) amount = amount.replace(/\./g, '');
    if (!/^\d+(?:[.,]\d{1,2})?$/.test(amount)) continue;
    const value = Number(amount.replace(',', '.'));
    if (!Number.isFinite(value)) continue;
    const months = Number(match[2]);
    phases.push({start:match.index,end:match.index+match[0].length,phase:match[1],months,value,
      text:`${labels[match[1]]} ${months} ay: ${String(value).replace('.', ',')} TL`});
  }
  return phases;
}

function withoutPricePhases(line) {
  const phases = pricePhases(line);
  if (!phases.length) return line;
  let remainder = line;
  for (const phase of phases.reverse()) remainder = remainder.slice(0,phase.start)+' '+remainder.slice(phase.end);
  remainder = remainder.replace(/\s+/g,' ').replace(/^[\s,;:|.]+|[\s,;:|.]+$/g,'').trim();
  return /^(?:ve|ile)$/i.test(remainder) ? '' : remainder;
}

function commercialTerms(lines) {
  // A phase may share a DOM row with another phase, or be split across rows.
  // Currency grouping/decimals are presentation, not a price change.
  const order = {ilk:0,ikinci:1,sonraki:2,son:3};
  const phases = pricePhases(lines.join(' ')).sort((a,b)=>order[a.phase]-order[b.phase]||a.months-b.months||a.value-b.value);
  const prices = [...new Set(phases.map(phase=>phase.text))];
  // The allowance itself is tracked as Data; retain the Non-Stop promise
  // separately so changing GB does not duplicate the same numeric change.
  const nonStop = lines.some(line => /\bnon[\s-]*stop\b/i.test(line)) ? ['Non-Stop internet'] : [];
  return [...prices, ...nonStop];
}

function withCommercialTerms(extras, lines) {
  // Existing versions may already contain the formerly verbatim price rows.
  // Remove only their price clauses, retaining unrelated conditions on the row.
  const preserved = extras.filter(line=>line!=='Non-Stop internet').map(withoutPricePhases).filter(Boolean);
  const additions = [...new Set(commercialTerms(lines))].filter(term => !preserved.includes(term));
  return [...preserved, ...additions];
}

function embeddedCardObservation(previous) {
  const raw = typeof previous.raw_text === 'string' ? previous.raw_text.trim() : '';
  if (!raw) return null;
  const identity = previous.identity_base || normalizeIdentity(previous.current_name || previous.name || '');
  if (!identity) return null;
  const cards = parseCards(raw.split(/\s*\|\s*|\r?\n/).join('\n'));
  if (cards.length < 2 || cards[0].identity_base !== identity) return null;
  const embedded = cards.slice(1).filter(card => isRedJuniorName(card.name));
  return embedded.length ? {first:cards[0],embedded} : null;
}

const observedFields = ['data_gb','bonus_data_gb','local_tr_minutes','international_minutes',
  'sms','validity_days','red_passport_days','price_try','extras_json'];
function sameObservationValue(a,b) {
  if (a == null && b == null) return true;
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (a == null || b == null || !['string','number'].includes(typeof a) || !['string','number'].includes(typeof b)
    || String(a).trim() === '' || String(b).trim() === '') return false;
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Number(a) === Number(b);
}

export function sameTariffObservation(left, right) {
  return observedFields.every(field=>sameObservationValue(left[field],right[field]));
}

function detailBoundaryObservation(previous) {
  const raw = typeof previous.raw_text === 'string' ? previous.raw_text.trim() : '';
  if (!raw) return null;
  const lines = raw.split(/\s*\|\s*|\r?\n/).map(line=>line.trim()).filter(Boolean);
  const boundary = lines.findIndex(line=>/^(Detayları Göster|Hemen Başvur|Satın Al)$/i.test(line));
  if (boundary < 1) return null;
  const prefix = parseCards(lines.slice(0,boundary+1).join('\n'));
  const name = previous.current_name || previous.name;
  const identity = previous.identity_base || normalizeIdentity(name || '');
  if (prefix.length !== 1 || !name || prefix[0].name !== name || prefix[0].identity_base !== identity
    || prefix[0].price_try == null || prefix[0].data_gb == null) return null;

  // A control label alone does not prove a spill. An exact following section
  // heading proves the remaining page footer is outside this card; otherwise
  // require complete following cards, including unsupported legacy shapes.
  let tail = lines.slice(boundary+1);
  while (/^(Hemen Başvur|Satın Al)$/i.test(tail[0] || '')) tail = tail.slice(1);
  if (!tail.length) return null;
  const sectionTail = isTariffSectionHeading(tail[0]);
  let following = 0;
  while (tail.length && !sectionTail) {
    const end = tail.findIndex(line=>/^Detayları Göster$/i.test(line));
    if (end < 2 || !isLikelyName(tail[0]) && !isRedJuniorName(tail[0])) return null;
    const body = tail.slice(1,end);
    if (!body.some(line=>/^(?:\d+(?:[.,]\d+)?\s*(?:GB|MB)\b|4\.5G$|İnternetsiz Paket$)/i.test(line))
      || findPrice(body) == null) return null;
    following++;
    tail = tail.slice(end+1);
    while (/^(Hemen Başvur|Satın Al)$/i.test(tail[0] || '')) tail = tail.slice(1);
  }
  if (!following && !sectionTail) return null;
  const legacy = parseCard(lines,previous.position || 0);
  if (!sameTariffObservation(previous, legacy)) return null;
  if (sameTariffObservation(previous, prefix[0])) return null;
  return prefix[0];
}

// Historical raw text proves which benefits belonged to the following Red
// Junior card. Correct only the comparison observation; keep row metadata and
// the persisted hash so the scanner can append a clean current version.
export function rebaseCardBoundaries(previous) {
  if (previous[comparisonRawText]) return previous;
  const rawLines = typeof previous.raw_text === 'string' ? previous.raw_text.split(/\s*\|\s*|\r?\n/) : [];
  if (Array.isArray(previous.extras_json)) {
    const extras = stripTariffSectionHeadings(previous.extras_json);
    const removed = previous.extras_json.filter(isTariffSectionHeading);
    const proven = removed.every(value => rawLines.some(line =>
      line.trim().toLocaleLowerCase('tr-TR') === value.trim().toLocaleLowerCase('tr-TR')));
    if (removed.length && proven) previous = {...previous, extras_json:extras};
  }
  const observation = embeddedCardObservation(previous);
  if (!observation) {
    const detail = detailBoundaryObservation(previous);
    if (!detail) return previous;
    const rebased = {...previous,[comparisonRawText]:detail.raw_text};
    for (const field of observedFields) rebased[field] = detail[field];
    return rebased;
  }
  const rebased = {...previous};
  for (const field of ['data_gb','bonus_data_gb','local_tr_minutes','international_minutes',
    'sms','validity_days','red_passport_days','price_try','extras_json','raw_text']) {
    rebased[field] = observation.first[field];
  }
  return rebased;
}

// This is evidence of an already observed card, not a newly launched tariff.
// Do not recover other cards opportunistically from legacy parsing changes.
export function recoverEmbeddedCards(previous) {
  return embeddedCardObservation(previous)?.embedded || [];
}

// Compare the old observation using the newly tracked commercial terms. This
// never edits historical versions, and preserves identity/hash. The sole price
// correction below requires raw evidence of the old phase-currency misread.
// The scanner can save an enriched current version without calling that parser
// enrichment a market change. Null legacy raw text cannot prove a new term.
export function rebaseCommercialTerms(previous, current) {
  const extras = Array.isArray(previous.extras_json) ? previous.extras_json : [];
  const comparisonRaw = previous[comparisonRawText] ?? previous.raw_text;
  const raw = typeof comparisonRaw === 'string' ? comparisonRaw.trim() : '';
  if (raw) {
    const lines = raw.split(/\s*\|\s*|\r?\n/).filter(Boolean), text = lines.join(' ');
    const rebased = {...previous, extras_json: withCommercialTerms(extras, lines)};
    const oldCurrency = text.match(/₺\s*(\d+(?:[.,]\d+)?)/)
      || text.match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*TL\b/i);
    if (oldCurrency && previous.price_try != null && Number(previous.price_try) === Number(oldCurrency[1].replace(',', '.'))
      && pricePhases(text).some(phase=>oldCurrency.index>=phase.start && oldCurrency.index<phase.end)) {
      const headline = findPrice(lines);
      if (headline != null) rebased.price_try = headline;
    }
    return rebased;
  }
  const normalizedExtras = withCommercialTerms(extras, extras);
  const known = commercialTerms(normalizedExtras);
  const currentTerms = [...new Set(commercialTerms(Array.isArray(current.extras_json) ? current.extras_json : []))];
  const isNonStop = term => term === 'Non-Stop internet';
  const unknown = currentTerms.filter(term => !known.some(old => isNonStop(old) === isNonStop(term)));
  return {...previous, extras_json: withCommercialTerms(normalizedExtras,[...normalizedExtras,...unknown])};
}

function findPrice(lines) {
  const text = lines.join(' ');
  // Phase clauses can also use a prefixed ₺. They must not displace the
  // separate headline price just because they appear earlier in the card.
  const raw = withoutPricePhases(text);

  // Handles both separate nodes (₺ / 3359) and compact renderings
  // such as "₺3359 / ay" or "₺ 449".
  let m = raw.match(/₺\s*(\d+(?:[.,]\d+)?)/);
  if (m) return Number(m[1].replace(',', '.'));

  // Fallback for text-only campaign cards that spell the currency out.
  m = raw.match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*TL\b/i);
  if (m) return Number(m[1].replace(',', '.'));
  const phases = pricePhases(text);
  return (phases.find(phase=>phase.phase==='ilk') || phases[0])?.value ?? null;
}

function firstNumber(text, re) {
  const m = text.match(re);
  return m ? Number(m[1].replace(',', '.').replace(/\.(?=\d{3}\b)/g, '')) : null;
}
function firstInt(text, re) {
  const m = text.match(re);
  return m ? parseInt(m[1].replace(/\./g, ''), 10) : null;
}

export function normalizeIdentity(name) {
  return name
    .toLocaleLowerCase('tr-TR')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:gb|mb)\b/gi, '')
    .replace(/[’']/g, '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
}
