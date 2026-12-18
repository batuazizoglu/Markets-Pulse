(() => {
  const section = document.getElementById('market-share-section');
  if (!section) return;
  const data = window.MarketPulseBthk;
  if (!data?.reports?.length) {
    section.textContent = 'BTHK verileri yüklenemedi. Sayfayı yenileyin.';
    return;
  }
  const {reports, operators} = data;
  const state = {quarter: reports.at(-1).id, mobile: 'active', isp: 'subscribers'};
  const mobileLabels = {active: 'Aktif hat', registered: 'Kayıtlı hat'};
  const ispLabels = {subscribers: 'Abone', revenue: 'Gelir'};
  const sum = pair => pair[0] + pair[1];
  const share = (pair, i) => pair[i] * 100 / sum(pair);
  const number = (v, digits = 0) => v.toLocaleString('tr-TR', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  });
  const percent = (v, digits = 2) => `%${number(v, digits)}`;
  const growth = (v, prior) => (v > prior ? '+' : v < prior ? '−' : '') + percent(Math.abs(v / prior - 1) * 100, 1);
  const signed = (v, digits = 0) => (v > 0 ? '+' : v < 0 ? '−' : '') + number(Math.abs(v), digits);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const paths = {
    arrow: 'M6 18 18 6M6 6h12v12',
    calendar: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    notes: 'M3 19h18M5 15l5-6 4 3 6-8m-6 0h6v6'
  };
  const icon = key => `<svg class="ms-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
  const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}${icon('arrow')}</a>`;
  const source = (report, page, label) => link(`${report.url}#page=${page}`, label);
  const delta = (n, digits) => n == null ? '<span class="ms-na">—</span>' :
    `<span class="ms-delta ${n > 0 ? 'ms-up' : n < 0 ? 'ms-down' : ''}">${signed(n, digits)} puan</span>`;
  function control(key, label, options) {
    return `<div class="ms-switch" role="group" aria-label="${label}">${Object.entries(options).map(([v, name]) =>
      `<button type="button" data-ms-key="${key}" data-ms-value="${v}" aria-pressed="${state[key] === v}">${name}</button>`
    ).join('')}</div>`;
  }

  function mobileCard(report, prev) {
    const key = state.mobile, pair = report[key], before = prev?.[key];
    const part = share(pair, 0);
    const note = before
      ? `${prev.id} dönemine göre <b>${signed(sum(pair) - sum(before))} hat</b>`
      : '2026 karşılaştırmasının başlangıç dönemi';
    return `<article class="ms-panel ms-mobile">
      <div class="ms-head"><h2>Mobil pazar payı</h2>${control('mobile', 'Mobil hat türü', mobileLabels)}</div>
      <div class="ms-split">
        <div class="ms-ring">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="52" pathLength="100" stroke="var(--ms-blue)" stroke-dasharray="${part - .55} 100" stroke-dashoffset="-.275"/>
            <circle cx="60" cy="60" r="52" pathLength="100" stroke="var(--ms-coral)" stroke-dasharray="${100 - part - .55} 100" stroke-dashoffset="${-part - .275}"/>
          </svg>
          <div><strong>${number(sum(pair))}</strong><span>${mobileLabels[key]}</span></div>
        </div>
        <div class="ms-operators">${operators.map((name, i) => `
          <div class="ms-op">
            <div class="ms-label"><i class="ms-dot ms-op-${i}"></i>${name}<span>${number(pair[i])} hat</span></div>
            <div class="ms-value"><strong>${percent(share(pair, i))}</strong>${before ? delta(share(pair, i) - share(before, i), 2) : ''}</div>
          </div>`).join('')}
        </div>
      </div>
      <div class="ms-foot"><span>${note}</span>${source(report, 18, 'Şekil 3')}</div>
    </article>`;
  }

  function lineCard(report) {
    const key = state.mobile, label = mobileLabels[key];
    const series = operators.map((name, i) => reports.map(r => share(r[key], i)));
    const halfRange = Math.ceil(Math.max(...series.flat().map(n => Math.abs(n - 50))) + 1);
    const x = i => 50 + 340 * i / (reports.length - 1);
    const y = n => 96 - 70 * (n - 50) / halfRange;
    const selected = reports.indexOf(report);
    const description = operators.map((name, i) => `${name} ${reports.map((r,j) => `${r.id} ${percent(series[i][j])}`).join(', ')}`).join('. ');
    const difference = series[0].at(-1) - series[0][0];
    return `<article class="ms-panel ms-trend">
      <div class="ms-head"><h2>${label} payının seyri</h2><div class="ms-legend">${operators.map((name,i) =>
        `<span><i class="ms-dot ms-op-${i}"></i>${name}</span>`).join('')}</div></div>
      <div class="ms-plot">
        <svg viewBox="0 0 440 218" role="img" aria-label="${description}">
          <rect x="${x(selected)-43}" y="3" width="86" height="213" rx="12" fill="var(--ms-wash)"/>
          <path d="M12 96H428" stroke="var(--ms-line)" stroke-dasharray="4 5"/>
          <text x="220" y="100" class="ms-mid">%50</text>
          ${series.map((values, i) => `<g class="ms-op-${i}">
            <polyline points="${values.map((n,j) => `${x(j)},${y(n)}`).join(' ')}" fill="none" stroke="currentColor" stroke-width="3.3" stroke-linejoin="round"/>
            ${values.map((n,j) => `<circle cx="${x(j)}" cy="${y(n)}" r="${j === selected ? 6.5 : 5}" stroke="var(--ms-surface)" stroke-width="2" fill="currentColor"/>
              <text x="${x(j)}" y="${y(n)+(i ? 23 : -14)}" fill="currentColor">${percent(n)}</text>`).join('')}</g>`).join('')}
          ${reports.map((r,i) => `<text x="${x(i)}" y="207" fill="${i === selected ? 'var(--ms-blue)' : 'var(--ms-hint)'}">${r.id}</text>`).join('')}
        </svg>
      </div>
      <div class="ms-foot"><span>${reports[0].id} → ${reports.at(-1).id} · KKTCELL</span>${delta(difference, 2)}</div>
    </article>`;
  }

  function ispCard(report, prev) {
    const key = state.isp, values = report[key], prior = prev?.[key];
    const gap = values.Netonline - values.Lifecell;
    const priorGap = prior && prior.Netonline - prior.Lifecell;
    return `<article class="ms-panel ms-isp">
      <div class="ms-head"><h2>İnternet servis sağlayıcıları</h2>${control('isp', 'İnternet pazar payı ölçütü', ispLabels)}</div>
      <div class="ms-callout">Netonline ile Lifecell arasındaki ${ispLabels[key].toLocaleLowerCase('tr-TR')} payı farkı
        <b>${number(gap, 1)} puan</b>${prior ? ` <span>(${prev.id} döneminde ${number(priorGap, 1)} puan)</span>` : ''}.</div>
      <table class="ms-bars" aria-label="${report.id} İSS ${ispLabels[key]} payları">
        <thead><tr><th scope="col">Sağlayıcı</th><th scope="col">${ispLabels[key]} payı</th>${prev ? `<th scope="col">Fark (${prev.id})</th>` : ''}</tr></thead>
        <tbody>${Object.entries(values).map(([name,value]) => `<tr>
          <th scope="row">${esc(name)}</th>
          <td><div class="ms-bar-value"><span aria-hidden="true"><i style="width:${value * 2}%"></i></span>${percent(value, 1)}</div></td>
          ${prev ? `<td>${delta(prior[name] == null ? null : value - prior[name], 1)}</td>` : ''}
        </tr>`).join('')}</tbody>
      </table>
      <div class="ms-foot"><span>İlk 10 sağlayıcı ve diğerleri<span class="ms-scale"> · Ölçek %0–50</span></span>${source(report, 54, 'Şekil 44')}</div>
    </article>`;
  }

  const metrics = [
    ['arpu', 'Aylık gelir / hat', 28, v => `${number(v, 2)} TL`],
    ['postpaidLoss', 'Faturalı kayıp oranı', 22, v => percent(v, 1)],
    ['prepaidLoss', 'Ön ödemeli kayıp oranı', 22, v => percent(v, 1)]
  ];
  const totals = [
    ['mobileSales', 'Mobil net satış', 25],
    ['ispSales', 'İSS geliri', 56],
    ['ports', 'Numara taşıma', 21]
  ];

  function notes(report, prev) {
    return `<article class="ms-panel ms-notes">
      <div class="ms-head"><h2>${icon('notes')}${report.id} değerlendirmesi</h2><span>Markets Pulse</span></div>
      ${report.insights.map(([title, body]) => `<div class="ms-story"><h3>${esc(title)}</h3><p>${esc(body)}</p></div>`).join('')}
      <table class="ms-detail" aria-label="${report.id} mobil operatör göstergeleri">
        <thead><tr><th scope="col">Mobil göstergeler</th>${operators.map(name => `<th scope="col">${name}</th>`).join('')}</tr></thead>
        <tbody>${metrics.map(([key, label, page, fmt]) => `<tr><th scope="row">${source(report, page, label)}</th>${report[key].map(v => `<td>${fmt(v)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
      <div class="ms-totals">${totals.map(([key, label, page]) => {
        const value = key === 'ports' ? number(report[key]) : `${number(report[key] / 1e6, 1)} mn TL`;
        return `<div>${source(report, page, label)}<strong>${value}</strong>
          ${prev ? `<span>${prev.id} → ${report.id} &nbsp; ${growth(report[key], prev[key])}</span>` : ''}</div>`;
      }).join('')}</div>
    </article>`;
  }

  function references() {
    return `<div class="ms-panel ms-references">
      <div class="ms-head"><h2>BTHK kitapçıkları</h2>${link(data.index, 'Tüm raporlar')}</div>
      <div class="ms-books">${reports.map(r => `<div>
        ${link(r.url, `2026 ${r.id} · ${r.period}`)}
        <span>${r.published} 2026 yayını</span>
        <div>${source(r, 18, 'Mobil · s. 16')} ${source(r, 54, 'İSS · s. 52')}</div>
      </div>`).join('')}</div>
      <details>
        <summary>Hesaplama yöntemi ve veri notları</summary>
        <ul>
          <li>Mobil pay, operatörün hat sayısının aynı türdeki iki operatör toplamına bölümüdür. Bir kişinin birden fazla hattı olabilir. BTHK’nın Şekil 3’te tam sayıya yuvarladığı payları hat adetlerinden iki ondalıkla hesapladık.</li>
          <li>Puan farklarını yuvarlamadan önceki paylardan, büyüme oranlarını önceki çeyrek değerinden hesapladık. Q1 bu dizinin başlangıcıdır. Seyir grafiği tüm dönemleri gösterir. Renkli sütun seçili çeyrektir.</li>
          <li>İSS abone ve gelir payları Şekil 44’ten ayrı ayrı alındı. Yuvarlama nedeniyle toplam %100’den sapabilir. Lifecell ile KKTCELL ayrıdır. “Diğer” grubunun bileşimi değişebilir. Önceki listede ayrı satırı olmayan sağlayıcının farkı “—” ile gösterilir.</li>
          <li>Aylık gelir, taahhütlü cihaz geliri hariç kullanıcı başına ortalama mobil gelirdir (Şekil 16). Operatörlerin mobil gelir payı bu tutardan hesaplanamaz. Kayıp oranlarını her çeyreğin kendi Şekil 9 metninden aldık. ${source(reports[2], 64, 'Q3 ekindeki')} geçmiş Telsim değerleri önceki kitapçıklarla uyuşmuyor.</li>
          <li>Numara taşıma, Şekil 7’deki başarılı işlem toplamıdır. ${source(reports[1], 21, 'Q2 net taşıma')} metni ile grafiği uyuşmadığı için operatör bazında net taşıma karşılaştırması yapmadık. ${source(reports[1], 56, 'Q2 İSS gelirinde')} metin düşüş belirtse de tutarlar 561,0 milyon TL’den 615,8 milyon TL’ye yükseldi. Değişimde tutarları esas aldık.</li>
        </ul>
      </details>
    </div>`;
  }

  function download() {
    const rows = [['Yıl', 'Dönem', 'Pazar', 'Sağlayıcı', 'Gösterge', 'Değer', 'Birim', 'Kaynak']];
    for (const r of reports) {
      const row = (market, name, label, v, unit, page) =>
        rows.push([2026, r.id, market, name, label, String(v).replace('.', ','), unit, r.url + '#page=' + page]);
      operators.forEach((name, i) => {
        for (const [k,label] of Object.entries(mobileLabels)) {
          row('Mobil', name, label, r[k][i], 'hat', 18);
          row('Mobil', name, label + ' payı', share(r[k], i).toFixed(2), '%', 18);
        }
        for (const [k,label,page] of metrics) row('Mobil', name, label, r[k][i], k === 'arpu' ? 'TL' : '%', page);
      });
      for (const [k,label] of Object.entries(ispLabels)) {
        for (const [name,n] of Object.entries(r[k])) row('İSS', name, label + ' payı', n, '%', 54);
      }
      for (const [k,label,page] of totals) row(k === 'ispSales' ? 'İSS' : 'Mobil', 'Toplam', label, r[k], k === 'ports' ? 'işlem' : 'TL', page);
    }
    const csv = rows.map(cols => cols.map(v => `"${String(v).replaceAll('"','""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff', csv], {type:'text/csv;charset=utf-8'}));
    a.download = 'BTHK-2026-pazar-payi.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function render() {
    const report = reports.find(r => r.id === state.quarter);
    const prev = reports[reports.indexOf(report) - 1];
    const expanded = section.querySelector('details')?.open;
    section.innerHTML = `<div class="ms-layout">
      <div class="ms-toolbar">
        <div class="ms-period"><strong>${icon('calendar')}2026</strong>
          ${control('quarter', 'Rapor dönemi', Object.fromEntries(reports.map(r => [r.id, r.id])))}
          <span aria-live="polite">${report.period}</span>
        </div>
        <div class="ms-actions">${link(report.url, `${report.id} raporu`)}
          <button type="button" data-ms-download aria-label="Tüm dönemleri CSV olarak indir">${icon('download')}CSV indir</button>
        </div>
      </div>
      ${mobileCard(report, prev)}${lineCard(report)}
      ${ispCard(report, prev)}${notes(report, prev)}
      ${references()}
    </div>`;
    if (expanded) section.querySelector('details').open = true;
  }

  section.addEventListener('click', e => {
    if (e.target.closest('[data-ms-download]')) return download();
    const button = e.target.closest('[data-ms-key]');
    if (!button) return;
    const {msKey, msValue} = button.dataset;
    if (state[msKey] === msValue) return;
    state[msKey] = msValue;
    render();
    section.querySelector(`[data-ms-key="${msKey}"][aria-pressed="true"]`).focus({preventScroll:true});
  });
  window.MarketPulseShare = {
    activate() {
      if (!section.querySelector('.ms-layout')) render();
    }
  };
})();
