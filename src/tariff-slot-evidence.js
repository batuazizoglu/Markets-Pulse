import * as cheerio from 'cheerio';
import {SOURCE_DEFS} from './config.js';
import {sha256} from './parser.js';

const catalogue = SOURCE_DEFS.find(source => source.slug === 'diger-faturali');
const path = new URL(catalogue.url).pathname;
const activeMenu = path.split('/').at(-1);
const acquisitionLinks = ['numara-tasima-teklifleri', 'yeni-musteri-alimi-teklifleri', 'faturali-hatta-gecis-teklifleri']
  .map(menu => `${path}?menu=${menu}`).sort();
const clean = value => String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();

function reject() {
  const error = new Error('Tarife kartlarının sağlayıcı kimlikleri doğrulanamadı. Son doğrulanmış veriler korundu.');
  error.code = 'TARIFF_CONTRACT_ERROR';
  throw error;
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { reject(); }
}

// Only decode Next.js data pushes. A package ID elsewhere in a script or in
// another component is not evidence that a particular card was rendered.
function flightRecords($) {
  const chunks = [];
  for (const node of $('script:not([src])').toArray()) {
    const type = clean($(node).attr('type')).toLowerCase();
    if (type && type !== 'text/javascript' && type !== 'application/javascript') continue;
    const match = /^self\.__next_f\.push\(([\s\S]*)\);?$/.exec($(node).text().trim());
    if (!match) continue;
    const frame = parseJson(match[1]);
    if (!Array.isArray(frame)) reject();
    if (frame[0] !== 1) continue;
    if (frame.length !== 2 || typeof frame[1] !== 'string') reject();
    chunks.push(frame[1]);
  }

  const bytes = Buffer.from(chunks.join(''));
  const records = new Map();
  for (let offset = 0; offset < bytes.length;) {
    const colon = bytes.indexOf(58, offset);
    if (colon < 0) reject();
    const id = bytes.toString('utf8', offset, colon);
    if (!/^[a-f0-9]*$/.test(id)) reject();
    offset = colon + 1;
    // Flight text records are byte-counted and can contain literal newlines.
    if (bytes[offset] === 84) {
      const comma = bytes.indexOf(44, offset);
      if (comma < 0) reject();
      const size = bytes.toString('utf8', offset + 1, comma);
      if (!/^[a-f0-9]+$/.test(size)) reject();
      offset = comma + 1 + Number.parseInt(size, 16);
      if (offset > bytes.length) reject();
      continue;
    }
    const end = bytes.indexOf(10, offset);
    if (end < 0) reject();
    if (id && (bytes[offset] === 91 || bytes[offset] === 123)) {
      if (records.has(id)) reject();
      records.set(id, parseJson(bytes.toString('utf8', offset, end)));
    }
    offset = end + 1;
  }
  return records;
}

function renderSlots(records) {
  const grids = [];
  const pending = [...records.values()];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node) && node[0] === '$' && node[1] === 'div' && typeof node[3]?.className === 'string') {
      const classes = clean(node[3].className).split(' ');
      if (classes.includes('max-w-4xl') && classes.includes('grid-cols-1') && classes.includes('grid')) {
        grids.push(node[3].children);
      }
    }
    for (const child of Object.values(node)) pending.push(child);
  }
  if (grids.length !== 1 || !Array.isArray(grids[0]) || !grids[0].length) reject();
  const resolve = node => typeof node === 'string' && /^\$L?[a-f0-9]+$/.test(node)
    ? records.get(node.replace(/^\$L?/, '')) : node;
  return grids[0].map((entry, index) => {
    const wrapper = resolve(entry), component = resolve(wrapper?.[3]?.children);
    if (!Array.isArray(wrapper) || wrapper[0] !== '$' || wrapper[1] !== 'div' || wrapper[2] !== String(index) ||
        !Array.isArray(component) || component[0] !== '$' || typeof component[1] !== 'string' ||
        !/^\$L[a-f0-9]+$/.test(component[1]) || component[3]?.activeMenu !== activeMenu ||
        !component[3].packageData) reject();
    return component[3].packageData;
  });
}

// Slot numbers bind the DOM to the CMS only within this response. They are
// never persistent offer IDs. Include every physical card, even excluded ones.
export function tariffSlotEvidence(html, source) {
  if (source?.slug !== catalogue.slug || typeof source.url !== 'string' || source.url.replace(/\/$/, '') !== catalogue.url ||
      typeof html !== 'string' || !/<\/body\s*>/i.test(html) || !/<\/html\s*>/i.test(html)) reject();
  const $ = cheerio.load(html);
  const slots = renderSlots(flightRecords($));
  const shells = $('div.shadow-full'), grid = shells.first().parent().parent(), wrappers = grid.children();
  if (!grid.hasClass('grid') || wrappers.length !== slots.length || shells.length !== slots.length) reject();
  const nav = grid.prev(), selected = nav.find('a.active_filter');
  if (selected.length !== 1 || selected.attr('href') !== path || clean(selected.text()) !== 'Tümü') reject();
  const menus = nav.find('a').toArray().map(node => $(node).attr('href')).filter(link => link?.endsWith('-teklifleri')).sort();
  if (menus.length !== acquisitionLinks.length || menus.some((href, i) => href !== acquisitionLinks[i])) reject();

  const ids = new Set();
  return slots.map(({id, attributes}, index) => {
    const wrapper = wrappers.eq(index), shell = wrapper.children('div.shadow-full');
    if (!wrapper.is('div') || shell.length !== 1 || shell[0] !== shells[index] ||
        !Number.isSafeInteger(id) || id <= 0 || ids.has(id) || typeof attributes?.title !== 'string') reject();
    ids.add(id);
    const sections = shell.children(), body = sections.eq(1).clone();
    body.find('script,style,noscript,svg').remove();
    const quota = body.find('h1.text-2xl'), price = body.find('h1.text-4xl');
    const title = clean(attributes.title), amount = clean(price.text());
    if (sections.length !== 2 || !sections.first().hasClass('rounded-t') ||
        !title || title !== clean(sections.first().text()) ||
        quota.length !== 1 || typeof attributes.Internet_Quota !== 'string' || !clean(quota.text()) ||
        clean(quota.text()) !== clean(attributes.Internet_Quota) || price.length !== 1 ||
        !/^\d+(?:[.,]\d{1,2})?$/.test(amount) || Number(amount.replace(',', '.')) !== attributes.Price) reject();
    body.find('h1,button,a').remove();
    body.find('div,p,span').append(' ');
    const terms = ` ${clean(body.text())} `;
    for (const field of ['StarFeature', 'CallMinutes', 'Sms', 'Add_Details', 'Add_Details2', 'Add_Details3']) {
      const value = attributes[field];
      if (value != null && (typeof value !== 'string' || (clean(value) && !terms.includes(` ${clean(value)} `)))) reject();
    }
    return {offerId: String(id), title, evidenceHash: sha256($.html(shell))};
  });
}
