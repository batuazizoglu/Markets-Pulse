import puppeteer from 'puppeteer';

const navy = '000F64', blue = '001484', cyan = '00C2FF', yellow = 'FFCA00';
const white = 'FFFFFF', muted = 'CFDDFF';
const index = 'https://www.bthk.org/pazar-verileri-sektorel-raporlar/';
const font = 'Arial';
const numeric = n => Number.isFinite(n) && n >= 0;
const rate = n => numeric(n) && n <= 100 ? n : null;
const number = (n, digits = 0) => n.toLocaleString('tr-TR', {
  minimumFractionDigits: digits, maximumFractionDigits: digits
});
const share = pair => Array.isArray(pair) && pair.length === 2 &&
  pair.every(n => Number.isSafeInteger(n) && n >= 0) && pair[0] + pair[1] > 0
  ? pair[0] * 100 / (pair[0] + pair[1]) : null;
const period = r => {
  const match = /^(20\d{2})-Q([1-4])$/.exec(r.key ?? `${r.year}-${r.id}`);
  if (!match) throw new TypeError('Geçersiz BTHK dönemi.');
  return {label: `${match[1]} Q${match[2]}`, order: Number(match[1]) * 4 + Number(match[2])};
};
function source(report) {
  try {
    const url = new URL(report.url);
    if (url.origin === 'https://www.bthk.org' && !url.username && !url.password &&
        /^\/Documents\/raporlar\/pazar-verileri-sektorel-raporlar\/[\w.%()-]+\.pdf$/i.test(url.pathname)) {
      return url.origin + url.pathname;
    }
  } catch { /* Older records may only have a publication period. */ }
  return index;
}

// Both formats share a single, numeric-only projection. Editorial text, remote
// images and HTML supplied by the monitor or a model never enter the document.
function summary(report, previous) {
  const now = period(report);
  const prior = previous && period(previous);
  if (prior && prior.order !== now.order - 1) throw new RangeError('BTHK dönemleri ardışık olmalıdır.');
  const currentShare = share(report.active), oldShare = share(previous?.active);
  if (currentShare == null) throw new TypeError('Aktif hat sayıları eksik.');
  const change = oldShare == null ? null : currentShare - oldShare;
  const title = change == null || Math.abs(change) < .005
    ? `KKTCELL’in aktif hat payı %${number(currentShare, 2)}`
    : `KKTCELL’in aktif hat payı ${number(Math.abs(change), 2)} puan ${change > 0 ? 'arttı' : 'düştü'}`;
  const [ours, theirs] = report.active;
  const subtitle = `KKTC’de ${number(ours + theirs)} hat aktif. KKTCELL ${number(ours)}, Telsim ${number(theirs)} hatta hizmet veriyor`;
  const header = label => prior ? [label, prior.label, now.label, 'Fark'] : [label, now.label];
  function row(label, get, digits = 1, unit = 'puan') {
    const value = get(report), old = prior && get(previous);
    const fmt = n => !numeric(n) ? '—' : unit === 'puan' ? `%${number(n, digits)}` : number(n, digits);
    if (!prior) return [label, fmt(value)];
    const diff = numeric(value) && numeric(old) ? value - old : null;
    const sign = diff == null || Math.abs(diff) < 0.5 * (10 ** -digits) ? '' : diff > 0 ? '+' : '−';
    return [label, fmt(old), fmt(value), diff == null ? '—' : `${sign}${number(Math.abs(diff), digits)} ${unit}`];
  }
  const mobile = [
    header('KKTCELL'),
    row('Aktif hat payı', r => share(r.active), 2),
    row('Kayıtlı hat payı', r => share(r.registered), 2),
    row('Aylık ARPU (TL)', r => r.arpu?.[0], 2, 'TL'),
    row('Faturalı kayıp oranı', r => rate(r.postpaidLoss?.[0])),
    row('Ön ödemeli kayıp oranı', r => rate(r.prepaidLoss?.[0]))
  ];
  const isp = [
    header('İnternet pazarı'),
    row('Lifecell abone payı', r => rate(r.subscribers?.Lifecell)),
    row('Lifecell gelir payı', r => rate(r.revenue?.Lifecell)),
    row('Netonline abone payı', r => rate(r.subscribers?.Netonline)),
    row('Netonline gelir payı', r => rate(r.revenue?.Netonline)),
    row('İSS geliri (milyon TL)', r => numeric(r.ispSales) ? r.ispSales / 1e6 : null, 1, 'mn TL')
  ];
  const loss = rate(report.prepaidLoss?.[0]), oldLoss = rate(previous?.prepaidLoss?.[0]);
  const prepaid = loss != null && oldLoss != null && loss > oldLoss;
  const life = rate(report.subscribers?.Lifecell), oldLife = rate(previous?.subscribers?.Lifecell);
  const decline = life != null && oldLife != null && life < oldLife;
  const steps = [
    prepaid ? 'Ön ödemeli hatlarda kayıp artışını satış kanalına ve ilk yükleme tarihine göre inceleyin.'
      : 'Yeni hatların 90 gün sonra aktif kalma oranını satış kanalına göre karşılaştırın.',
    decline ? 'Lifecell’de başvurudan kuruluma geçiş oranını bölgelere göre karşılaştırın.'
      : 'Lifecell’de yeni abonelerin aylık gelirini paket ve satış kanalı bazında karşılaştırın.'
  ];
  const periods = [prior?.label, now.label].filter(Boolean).join(' ve ');
  const note = [...mobile, ...isp].flat().includes('—') ? ' Çizgi, eksik veriyi gösterir.' : '';
  const foot = `BTHK, Elektronik Haberleşme Sektörü 3 Aylık Veriler Raporu, ${periods}. Mobil paylar hat sayılarından hesaplandı.${note}`;
  return {title, period:now.label, subtitle, mobile, isp, steps, foot, url:source(report),
    urls:[previous,report].filter(Boolean).map(r => `${period(r).label}  ${source(r)}`)};
}

const columns = [36, 496];
const width = 428, rowHeight = 36, tableTop = 144;
const colWidths = n => n === 4 ? [171, 75, 75, 107] : [268, 160];
const inch = pt => pt / 72;
function layout(doc) {
  const lines = [
    ['Brand', 'Markets Pulse by Turkcell', 36, 14, 312, 22, 14, cyan],
    ['Period', 'KKTC PAZAR PAYI   /   '+doc.period, 602, 14, 322, 22, 13, yellow, 'right'],
    ['Title', doc.title, 36, 43, 888, 45, 32, white],
    ['Subtitle', doc.subtitle, 36, 90, 888, 30, 17, muted],
    ['Source', doc.foot, 36, 497, 888, 33, 10.5, muted]
  ];
  const tables = [doc.mobile,doc.isp].map((rows,i) => {
    const x = columns[i];
    lines.push(['Action heading', i ? 'LIFECELL İÇİN ÖNERİ' : 'KKTCELL İÇİN ÖNERİ', x, 387, width, 22, 13, yellow],
      ['Recommendation',doc.steps[i],x,411,width,73,16,white]);
    const sizes = colWidths(rows[0].length);
    const cells = rows.map((row,j) => row.map((text,k) => {
      const current = k === (row.length === 4 ? 2 : 1);
      return {
        text, align:k ? 'right' : 'left', strong:current || !j,
        color: current && j ? '001484' : j ? '132651' : white,
        fill: !j ? blue : current ? 'DFF6FF' : j % 2 ? white : 'F0F5FF'
      };
    }));
    return {x,sizes,cells};
  });
  return {tables, lines:lines.map(([role,text,x,y,w,h,size,color,align='left']) =>
    ({role,text,x,y,w,h,size,color,align,bold:['Brand','Period','Title','Action heading'].includes(role)}))};
}

export async function bthkPptx(report, previous) {
  const doc = summary(report, previous);
  const {default: Presentation} = await import('pptxgenjs');
  const deck = new Presentation();
  deck.layout = 'LAYOUT_WIDE';
  deck.title = doc.title;
  deck.author = 'Markets Pulse by Turkcell';
  deck.theme = {headFontFace:font,bodyFontFace:font,lang:'tr-TR'};
  const slide = deck.addSlide();
  slide.background = {color: navy};
  const {lines,tables} = layout(doc);
  for (const {role,text,x,y,w,h,size,color,bold,align} of lines) {
    slide.addText(text, {
      x:inch(x), y:inch(y), w:inch(w), h:inch(h), objectName:role,
      fontFace:font, fontSize:size, lang:'tr-TR', bold, color, align, valign:'top',
      margin:0, paraSpaceAfter:0, paraSpaceBefore:0, wrap:true,
      ...(role === 'Source' ? {hyperlink:{url:doc.url}} : {})
    });
  }
  for (const {x,sizes,cells} of tables) {
    const rows = cells.map(row => row.map(({text, align, strong, color, fill}) =>
      ({text,options:{align,bold:strong,color,fill:{color:fill}}})));
    slide.addTable(rows, {
      objectName:cells[0][0].text, x:inch(x), y:inch(tableTop), w:inch(width),
      colW:sizes.map(inch), rowH:inch(rowHeight), autoPage:false,
      fontFace:font, fontSize:13.5, lang:'tr-TR', margin:[0,inch(7),0,inch(7)],
      border:{type:'none'}, valign:'middle', paraSpaceBefore:0, paraSpaceAfter:0
    });
  }
  slide.addNotes(['Kaynaklar',...doc.urls, 'Pay farkları yuvarlamadan önceki değerlerle hesaplandı.'].join('\n'));
  return Buffer.from(await deck.write({outputType:'nodebuffer',compression:true}));
}

function printHtml(doc) {
  const escape = s => s.replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const {lines,tables} = layout(doc);
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <title>${escape(doc.title)}</title>
    <style>
      @page {size:960pt 540pt;margin:0}
      body{margin:0;background:#${navy};font-family:${font},sans-serif;print-color-adjust:exact}
      div,table{position:absolute}div{line-height:1.2}
      table{table-layout:fixed;border-spacing:0;border-collapse:collapse;font-size:13.5pt}
      th,td{box-sizing:border-box;height:${rowHeight}pt;padding:0 7pt;white-space:nowrap;vertical-align:middle}
      a{color:inherit;text-decoration:none}
    </style></head><body>
    ${lines.map(({role,text,x,y,w,h,size,color,bold,align}) =>
      `<div style="left:${x}pt;top:${y}pt;width:${w}pt;height:${h}pt;font-size:${size}pt;color:#${color};font-weight:${bold?700:400};text-align:${align}">${
        role === 'Source' ? `<a href="${escape(doc.url)}">${escape(text)}</a>` : escape(text)
      }</div>`).join('')}
    ${tables.map(({x,sizes,cells}) =>
      `<table style="left:${x}pt;top:${tableTop}pt;width:${width}pt"><colgroup>${sizes.map(w => `<col style="width:${w}pt">`).join('')}</colgroup>${
        cells.map((row,j) => `<tr>${row.map(({text,align,strong,color,fill}) =>
          `<${j?'td':'th'} style="text-align:${align};font-weight:${strong?700:400};color:#${color};background:#${fill}">${escape(text)}</${j?'td':'th'}>`
        ).join('')}</tr>`).join('')
      }</table>`).join('')}
    </body></html>`;
}

export async function bthkPdf(report, previous, {executablePath} = {}) {
  const html = printHtml(summary(report, previous));
  const browser = await puppeteer.launch({
    headless:true, executablePath,
    args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-zygote']
  });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setViewport({width:1280,height:720});
    await page.emulateMediaType('print');
    await page.setContent(html, {waitUntil:'load',timeout:15000});
    const fits = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.querySelectorAll('div,th,td')].every(el =>
        el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
    });
    if (!fits) throw new Error('BTHK özeti tek sayfaya sığmadı.');
    return Buffer.from(await page.pdf({printBackground:true,preferCSSPageSize:true,timeout:30000}));
  } finally {
    await browser.close();
  }
}
