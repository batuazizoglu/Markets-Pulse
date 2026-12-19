(() => {
  const section = document.getElementById('market-share-section');
  if (!section) return;
  const offline = Boolean(window.MarketPulseBthk);
  let data, reports, operators, request, contextVersion = 0;
  const state = {view:'summary', mobile:'active', isp:'subscribers', metric:'active', quarter:null, year:null};
  const label = r => r.key.replace('-', ' ');
  const yearRows = () => reports.filter(r => r.year === state.year);
  const historyTo = r => reports.filter(row => row.key <= r.key);
  const tabs = {summary:'Genel bakış', trends:'Geçmiş dönemler', goals:'Hedefler ve simülasyon', strategy:'Rekabet ve analiz', archive:'Rapor arşivi'};
  const byKey = key => reports.find(r => r.key === key);
  async function api(endpoint, post = false) {
    const response = await fetch('/api/bthk/' + endpoint, post ? {
      method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'
    } : {cache:'no-store'});
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }
  function load(value) {
    if (!value?.reports?.length) throw new Error('Empty archive');
    ({reports,operators}=value);
    data=value;
    const latest=reports.at(-1);
    state.year ??= latest.year;
    state.quarter ??= latest.id;
  }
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
  const source = (report, key, name) => link(`${key === 'ports' && report.portsUrl || report.url}#page=${report.pages[key]}`, name);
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
      ? `${label(prev)} dönemine göre <b>${signed(sum(pair) - sum(before))} hat</b>`
      : 'Arşivin ilk çeyreği';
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
      <div class="ms-foot"><span>${note}</span>${source(report, 'mobile', 'Mobil · PDF')}</div>
    </article>`;
  }

  function lineCard(report) {
    const key = state.mobile, label = mobileLabels[key], reports = yearRows();
    const series = operators.map((name, i) => reports.map(r => share(r[key], i)));
    const halfRange = Math.ceil(Math.max(...series.flat().map(n => Math.abs(n - 50))) + 1);
    const x = i => reports.length === 1 ? 220 : 50 + 340 * i / (reports.length - 1);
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
      <div class="ms-foot"><span>${reports[0].id} → ${reports.at(-1).id} · KKTCELL</span>${reports.length > 1 ? delta(difference, 2) : "Tek dönem"}</div>
    </article>`;
  }

  function ispComparison(report, prev, key) {
    const values = report[key], prior = prev?.[key];
    const lead = Object.keys(values).filter(n => n !== 'Diğer').slice(0,2);
    const gap = values[lead[0]] - values[lead[1]];
    const priorGap = prior && prior[lead[0]] - prior[lead[1]];
    return `<div aria-hidden="${key !== state.isp}">${esc(lead[0])} ile ${esc(lead[1])} arasındaki ${ispLabels[key].toLocaleLowerCase('tr-TR')} payı farkı
        <b>${number(gap, 1)} puan</b>${Number.isFinite(priorGap) ? ` <span>(${label(prev)} döneminde ${number(Math.abs(priorGap), 1)} puan)</span>` : ''}.</div>`;
  }

  function ispResults(report, prev) {
    const key = state.isp, values = report[key], prior = prev?.[key];
    const scale = Math.max(50, Math.ceil(Math.max(...Object.values(values)) / 10) * 10);
    return `<div class="ms-callout ms-isp-comparison" aria-live="polite">
        ${Object.keys(ispLabels).map(metric => ispComparison(report, prev, metric)).join('')}
      </div>
      <table class="ms-bars" aria-label="${report.id} İSS ${ispLabels[key]} payları">
        <thead><tr><th scope="col">Sağlayıcı</th><th scope="col">${ispLabels[key]} payı</th>${prev ? `<th scope="col">Fark (${prev.id})</th>` : ''}</tr></thead>
        <tbody>${Object.entries(values).map(([name,value]) => `<tr>
          <th scope="row">${esc(name)}</th>
          <td><div class="ms-bar-value"><span aria-hidden="true"><i style="width:${value * 100 / scale}%"></i></span>${percent(value, 1)}</div></td>
          ${prev ? `<td>${delta(!Object.hasOwn(prior,name) ? null : value - prior[name], 1)}</td>` : ''}
        </tr>`).join('')}</tbody>
      </table>
      <div class="ms-foot"><span>İlk ${Object.keys(values).length - 1} sağlayıcı ve diğerleri<span class="ms-scale"> · Ölçek %0–${scale}</span></span>${source(report, 'isp', 'İSS · PDF')}</div>`;
  }

  function ispCard(report, prev) {
    return `<article class="ms-panel ms-isp">
      <div class="ms-head"><h2>İnternet servis sağlayıcıları</h2>${control('isp', 'İnternet pazar payı ölçütü', ispLabels)}</div>
      <div class="ms-isp-results">${ispResults(report, prev)}</div>
    </article>`;
  }

  const metrics = [
    ['arpu', 'Aylık gelir / hat', 'arpu', v => `${number(v, 2)} TL`],
    ['postpaidLoss', 'Faturalı kayıp oranı', 'loss', v => percent(v, 1)],
    ['prepaidLoss', 'Ön ödemeli kayıp oranı', 'loss', v => percent(v, 1)]
  ];
  const totals = [
    ['mobileSales', 'Mobil net satış', 'mobileSales'],
    ['ispSales', 'İSS geliri', 'ispSales'],
    ['ports', 'Numara taşıma', 'ports']
  ];

  function notes(report, prev) {
    return `<article class="ms-panel ms-notes">
      <div class="ms-head"><h2>${icon('notes')}${report.id} değerlendirmesi</h2><span>Markets Pulse</span></div>
      ${stories(report,prev).map(([title, body]) => `<div class="ms-story"><h3>${esc(title)}</h3><p>${esc(body)}</p></div>`).join('')}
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


  function stories(r,prev) {
    if (r.insights?.length) return r.insights;
    const d = share(r.active,0);
    const leader = Object.keys(r.subscribers)[0];
    const spread = r.arpu[0]-r.arpu[1];
    return [
      ['Aktif hatlar', `KKTCELL’in payı ${percent(d)}. ${prev ? `Önceki çeyreğe göre değişim ${signed(d-share(prev.active,0),2)} puan.` :
        `İki operatörde toplam ${number(sum(r.active))} aktif hat var.`}`],
      ['Hat başına gelir', `Aylık gelirde ${spread>=0?'KKTCELL':'Telsim'} ${number(Math.abs(spread),2)} TL önde. Bu gösterge nominal TL cinsinden.`],
      ['İnternette abone dağılımı', `${leader}, ${percent(r.subscribers[leader],1)} ile ilk sırada. ${r.subscribers.Lifecell != null && r.revenue.Lifecell != null ?
        `Lifecell’in abone payı ${percent(r.subscribers.Lifecell,1)}, gelir payı ${percent(r.revenue.Lifecell,1)}.` : ''}`]
    ];
  }
  const track = {
    active:['Aktif hat payı',r=>r.active.map((_,i)=>share(r.active,i)),'mobile','%',2],
    registered:['Kayıtlı hat payı',r=>r.registered.map((_,i)=>share(r.registered,i)),'mobile','%',2],
    volume:['Aktif hat sayısı',r=>r.active,'mobile','hat',0],
    subscribers:['İSS abone payı',r=>[r.subscribers.Lifecell,r.subscribers.Netonline],'isp','%',1,['Lifecell','Netonline']],
    revenue:['İSS gelir payı',r=>[r.revenue.Lifecell,r.revenue.Netonline],'isp','%',1,['Lifecell','Netonline']],
    ports:['Numara taşıma',r=>[r.ports,r.netPorts],'ports','işlem',0,['Toplam','KKTCELL net']],
    arpu:['Aylık ARPU',r=>r.arpu,'arpu','TL',2],
    income:['Sektör gelirleri',r=>[r.mobileSales/1e6,r.ispSales/1e6],'mobileSales','mn TL',1,['Mobil','İSS']],
    prepaid:['Ön ödemeli kayıp',r=>r.prepaidLoss,'loss','%',1],
    postpaid:['Faturalı kayıp',r=>r.postpaidLoss,'loss','%',1],
    mix:['Faturalı hat oranı',r=>r.postpaidMix||[null,null],'mix','%',1]
  };
  function trends(report) {
    const [name,get,page,unit,precision,names=operators]=track[state.metric];
    const rows = historyTo(report);
    const q=reports.find(r=>r.year===report.year-1 && r.id===report.id);
    const prev=rows.at(-2);
    const fmt=(n,i)=>n==null?'—':unit==='%'?percent(n,precision)
      :state.metric==='ports'&&i===1?'≈ '+signed(n):`${number(n,precision)} ${unit}`;
    const compare=(row,i)=>{
      const x=get(report)[i], before=row && get(row)[i];
      if (before==null || x==null) return '—';
      return unit==='%'?delta(x-before,precision):`${signed(x-before,precision)} ${unit}`;
    };
    const same=rows.filter(r=>r.id===report.id);
    const peak=Math.max(1,...rows.map(r=>get(r)[0]??0));
    const series = rows.map(r=>get(r)[0]);
    const low=Math.min(...series.filter(v=>v!=null));
    const narrative={
      mix:'Her oran, ilgili operatörün kendi aktif hatları içindeki faturalı hatları gösterir. Pazar payı olarak yorumlanamaz.',
      ports:'Başarılı taşıma işlemleri ve KKTCELL’in yaklaşık net kazanımı gösterilir. Çelişen veya açıklanmayan net değerler boş bırakıldı. Net taşıma, toplam hat değişiminin yalnızca bir bileşenidir.',
      revenue:'Sağlayıcılar ayrı gösterilir. Pay değişiminden tek başına TL cinsinden gelir ya da kârlılık değişimi çıkarmayın.',
      income:'Mobil net satışlar ve internet servis sağlayıcılarının dönem gelirleri nominal TL cinsindendir. İki tutarı toplayarak toplam sektör geliri hesaplamayın.',
      arpu:'Hat başına aylık ortalama gelir taahhütlü cihaz gelirini dışarıda bırakır. Nominal tutarlar enflasyona göre düzeltilmedi.'
    };
    return `<article class="ms-panel ms-wide">
      <div class="ms-head"><h2>${name} · ${label(report)}</h2>
      <select aria-label="Karşılaştırma göstergesi" data-ms-select="metric">${Object.entries(track).map(([v,[n]])=>
        `<option value="${v}" ${state.metric===v?'selected':''}>${n}</option>`).join('')}</select></div>
      <table class="ms-matrix"><thead><tr><th>Gösterge</th><th>${report.id}</th><th>Çeyreklik fark</th><th>Yıllık fark</th></tr></thead>
      <tbody>${names.map((n,i)=>`<tr><th scope="row">${n}</th><td>${fmt(get(report)[i],i)}</td><td>${compare(prev,i)}</td><td>${compare(q,i)}</td></tr>`).join('')}</tbody></table>
      <div class="ms-track-title"><b>${names[0]} · ${name}</b><span>${low===peak?'':`En düşük ${fmt(low,0)} · `}En yüksek ${fmt(peak,0)}</span></div>
      <div class="ms-track-scroll" role="region" aria-label="Çeyrek grafiği" tabindex="0"><div class="ms-track">
        ${rows.map((r,i)=>`<button type="button" data-jump="${r.key}" aria-label="${label(r)} ${fmt(series[i],0)}" class="${r===report?'selected':r.id===report.id?'season':''}">
          <strong>${series[i]==null?'—':number(series[i],precision)}</strong><i style="height:${(series[i]??0)*110/peak}px"></i>
          <span>${r.id}</span><small>${r.year}</small>
        </button>`).join('')}
      </div></div>
      <p class="ms-hint">Grafikte bir dönemi seçerek o çeyreğe dönebilirsiniz. ${narrative[state.metric]||'Farklar seçili çeyreğin önceki çeyrekle ve geçen yılın aynı dönemiyle karşılaştırmasıdır.'}</p>
    </article>
    <article class="ms-panel"><h2>Aynı çeyrek · ${report.id}</h2>
      ${seriesTable(same,get,fmt,names,page)}
      <p class="ms-hint">Aynı ayları karşılaştırmak mevsimselliği incelemeye yardımcı olur. Öğrencilerin ve turistlerin etkisini ayırmak için segment verisi gerekir.</p>
      ${state.metric==='revenue'?'<p class="ms-hint">2023 ve 2024 arasında sağlayıcı listesi değişti. Ticari sonuç çıkarmadan önce sınıflandırmayı kontrol edin.</p>':''}
    </article>
    <article class="ms-panel"><h2>Son 12 ay · Dönem sonları</h2>
      ${seriesTable(rows.slice(-5),get,fmt,names,page)}
      <p class="ms-hint">Başlangıç ve bitiş değerleri dahil. “—” açıklanmayan veya doğrulanamayan veriyi gösterir.</p>
    </article>`;
  }

  function seriesTable(rows,get,fmt,names,page) {
    return `<table class="ms-matrix"><thead><tr><th>Dönem</th>${names.map(n=>`<th>${n}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r=>`<tr><th scope="row">${source(r,r.pages[page]?page:'mobile',label(r))}</th>${get(r).map((v,i)=>
        `<td>${state.metric==='income' && i ? source(r,'ispSales',fmt(v,i)) : fmt(v,i)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  function references(report) {
    const group=yearRows();
    return `<div class="ms-panel ms-references">
      <div class="ms-head"><h2>BTHK kitapçıkları · ${report.year}</h2>${link(data.index,'Tüm raporlar')}</div>
      <div class="ms-books">${group.map(r=>`<div>
        ${link(r.url,`${label(r)} · ${r.period}`)}
        <span>${esc(r.published)} yayını</span>
        <div>${source(r,'mobile',`Mobil · PDF ${r.pages.mobile}`)} ${source(r,'isp',`İSS · PDF ${r.pages.isp}`)}</div>
      </div>`).join('')}</div>
      ${[report.mobileNote,report.ispNote].filter(Boolean).map(t=>`<p class="ms-callout">${esc(t)}</p>`).join('')}
      <details>
        <summary>Hesaplama yöntemi ve veri notları</summary>
        <ul>
          <li>Mobil pay, operatörün hat sayısının aynı türdeki iki operatör toplamına bölümüdür. Bir kişinin birden fazla hattı olabilir. Yuvarlama öncesi değerlerden puan farkı hesaplarız.</li>
          <li>İSS abone ve gelir paylarını ayrı ele aldık. Yuvarlama nedeniyle toplam %100’den sapabilir. Lifecell ile KKTCELL ayrıdır. “Diğer” grubunun bileşimi değişebilir. Önceki listede bulunmayan sağlayıcının farkı “—” ile gösterilir.</li>
          <li>Aylık gelir, taahhütlü cihaz geliri hariç kullanıcı başına ortalama mobil gelirdir. Kayıp oranlarını her çeyreğin kendi metninden aldık. ${source({...byKey('2026-Q3'),pages:{appendix:64}},'appendix','2026 Q3 ekindeki')} geçmiş Telsim değerleri önceki kitapçıklarla uyuşmuyor.</li>
          <li>2023 Q1 ve Q2 taşıma toplamı için ${source(byKey('2023-Q3'),'ports','2023 Q3 geçmiş grafiğini')} kullandık. ${source(byKey('2026-Q2'),'ispSales','2026 Q2 İSS gelirinde')} metin düşüş belirtse de tutarlar 561,0 milyon TL’den 615,8 milyon TL’ye yükseldi. Değişimde tutarları esas aldık.</li>
        </ul>
      </details>
    </div>`;
  }
  function download() {
    const rows = [['Yıl', 'Dönem', 'Pazar', 'Sağlayıcı', 'Gösterge', 'Değer', 'Birim', 'Kaynak']];
    for (const r of reports) {
      const row = (market, name, label, v, unit, page) =>
        rows.push([r.year, r.id, market, name, label, String(v).replace('.', ','), unit, (page === 'ports' && r.portsUrl || r.url) + '#page=' + r.pages[page]]);
      operators.forEach((name, i) => {
        for (const [k,label] of Object.entries(mobileLabels)) {
          row('Mobil', name, label, r[k][i], 'hat', 'mobile');
          row('Mobil', name, label + ' payı', share(r[k], i).toFixed(2), '%', 'mobile');
        }
        if (r.postpaidMix) row('Mobil',name,'Faturalı hat oranı',r.postpaidMix[i],'%','mix');
        if (r.netPorts != null) row('Mobil',name,'Yaklaşık net taşıma',i ? -r.netPorts : r.netPorts,'işlem','ports');
        for (const [k,label,page] of metrics) row('Mobil', name, label, r[k][i], k === 'arpu' ? 'TL' : '%', page);
      });
      for (const [k,label] of Object.entries(ispLabels)) {
        for (const [name,n] of Object.entries(r[k])) row('İSS', /^[=+@-]/.test(name)?"'"+name:name, label + ' payı', n, '%', 'isp');
      }
      for (const [k,label,page] of totals) row(k === 'ispSales' ? 'İSS' : 'Mobil', 'Toplam', label, r[k], k === 'ports' ? 'işlem' : 'TL', page);
    }
    const csv = rows.map(cols => cols.map(v => `"${String(v).replaceAll('"','""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff', csv], {type:'text/csv;charset=utf-8'}));
    a.download = 'BTHK-pazar-payi.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }


  function strategy(r, prev) {
    const baseline = byKey('2026-Q3');
    const before = r.key <= baseline.key;
    return `<article class="ms-panel ms-wide">
      <div class="ms-head"><h2>Rekabet özeti · ${label(r)}</h2>${source(r,'ports','Numara taşıma')}</div>
      <div class="ms-story-grid">${stories(r,prev).map(([title,body])=>`<div class="ms-story"><h3>${esc(title)}</h3><p>${esc(body)}</p></div>`).join('')}</div>
      <div class="ms-callout">Başarılı taşıma <b>${number(r.ports)}</b> · KKTCELL net <b>${r.netPorts == null?'doğrulanamadı':`yaklaşık ${signed(r.netPorts)}`}</b>.
        ${r.netPorts == null ? 'Yalnızca toplam işlem sayısı doğrulandı.' : 'Bu değer aktif hatlardaki toplam değişimi açıklamak için tek başına yeterli değildir.'}</div>
      <div class="ms-story"><h3>5G öncesi ve sonrası</h3><p>${before ?
        '15 Kasım 2026 öncesindeki son tam çeyrek 2026 Q3’tür. Karşılaştırma için geçiş çeyreği 2026 Q4 ve ilk tam çeyrek 2027 Q1 verileri gerekir.' :
        `${label(r)} aktif hat payı ile 2026 Q3 baz dönemi arasındaki fark ${signed(share(r.active,0)-share(baseline.active,0),2)} puan. ${r.key==='2026-Q4'?'Geçiş çeyreği yalnızca kısmen 5G dönemini kapsar.':''} Bu fark tek başına 5G etkisini göstermez.`} ${link('https://www.kktcell.com/kurumsal/yardim/5g/5g-nedir','5G başlangıcı')}</p></div>
    </article>
    <div class="ms-panel ms-wide" id="ms-events" aria-live="polite">
      ${offline||data.archiveOnly?'Paket ve reklam gözlemleri ile yapay zekâ değerlendirmesi için Markets Pulse oturumu gerekir.':'Dönem gözlemleri yükleniyor…'}
    </div>`;
  }
  function analysisBox(a) {
    if (!a) return data.admin?.ai ? `<button type="button" class="ms-action" data-analyze>Yapay zekâ ile değerlendir</button>` : '';
    return `<h2>Yapay zekâ değerlendirmesi</h2><p class="ms-hint">${esc(a.summary)}</p>
      <div class="ms-story-grid">${Object.entries({strengths:'Güçlü yönler', risks:'Riskler', actions:'Dijital kanal aksiyonları', priorities:'Gelecek çeyrek'}).map(([key,title])=>
        `<div class="ms-story"><h3>${title}</h3>${a[key].map(line=>`<p>${esc(line)}</p>`).join('')}</div>`).join('')}</div>`;
  }
  async function events(report,version) {
    const box=section.querySelector('#ms-events');
    try {
      const result=await api(`${report.key}/context`);
      if (version!==contextVersion) return;
      box.innerHTML=`<div class="ms-head"><h2>Markets Pulse gözlemleri</h2><span>${result.partial?'Kısmi kapsam':'Gözlem tarihine göre'}</span></div>
        <div class="ms-counts">${Object.entries(result.counts).map(([type,n])=>`<div>${esc(type)}<b>${n==null?'—':number(n)}</b></div>`).join('')}</div>
        ${result.notes.map(s=>`<p class="ms-hint">${esc(s)}</p>`).join('')}
        <div class="ms-timeline">${result.events.map(v=>`<div><time>${esc(v.day)}</time><strong>${esc(v.type)}</strong>
          <div>${esc(v.title)}<p>${esc(v.detail)}</p></div></div>`).join('') || '<p>Seçilen dönem için kayıt gösterilemiyor.</p>'}</div>
        <div id="ms-ai">${analysisBox(result.analysis)}</div>`;
      const generate=box.querySelector('[data-analyze]');
      if (generate) generate.onclick=async()=>{
        generate.disabled=true;
        generate.textContent='Değerlendirme hazırlanıyor…';
        try {
          const value=await api(`${report.key}/analysis`,true);
          box.querySelector('#ms-ai').innerHTML=analysisBox(value.analysis);
        } catch {
          generate.disabled=false;
          generate.textContent='Değerlendirme alınamadı. Daha sonra tekrar dene';
        }
      };
    } catch { box.textContent='Bu çeyreğin gözlemlerine erişilemedi. BTHK verileri kullanılabilir.' }
  }

  function render() {
    const version=++contextVersion;
    const r=byKey(`${state.year}-${state.quarter}`), group=yearRows();
    const prev=reports[reports.indexOf(r)-1];
    const expanded=section.querySelector('.ms-references details')?.open;
    const body = {
      summary:()=>mobileCard(r,prev)+lineCard(r)+ispCard(r,prev)+notes(r,prev)+references(r),
      trends:()=>trends(r),
      goals:()=>'<div id="ms-goals-area"></div>',
      strategy:()=>strategy(r,prev),
      archive:()=>references(r)+`<div class="ms-panel ms-wide"><div class="ms-head"><h2>Yayımlanan ${reports.length} rapor</h2></div>
        <div class="ms-archive">${reports.slice().reverse().map(row=>`<div>
          <button type="button" data-jump="${row.key}">${label(row)}</button>
          <span>${row.period} · ${esc(row.published)}</span>${link(row.url,'PDF')}
          ${[row.mobileNote,row.ispNote].filter(Boolean).map(s=>`<small>${esc(s)}</small>`).join('')}
        </div>`).join('')}</div></div>${data.admin?'<div id="ms-review" class="ms-wide"></div>':''}`
    };
    section.innerHTML=`<div class="ms-layout">
      <div class="ms-toolbar">
        <div class="ms-period"><strong>${icon('calendar')}<select data-ms-select="year" aria-label="Rapor yılı">
          ${[...new Set(reports.map(v=>v.year))].map(year=>`<option ${state.year===year?'selected':''}>${year}</option>`).join('')}
        </select></strong>
          ${control('quarter','Rapor dönemi',Object.fromEntries(group.map(x=>[x.id,x.id])))}
          <span aria-live="polite">${r.period}</span>
        </div>
        <div class="ms-actions">${link(r.url,`${r.id} raporu`)}
          ${offline||data.archiveOnly?'':`<a href="/api/bthk/${r.key}/export/pdf" download>Özet PDF</a><a href="/api/bthk/${r.key}/export/pptx" download>PowerPoint</a>`}
          <button type="button" data-ms-download aria-label="Tüm dönemleri CSV olarak indir">${icon('download')}CSV indir</button>
        </div>
      </div>
      <nav class="ms-tabs ms-wide" aria-label="Pazar payı görünümleri">${Object.entries(tabs).map(([key,name])=>
        `<button type="button" data-view-ms="${key}" ${state.view===key?'aria-current="page"':''}>${name}</button>`).join('')}</nav>
      ${data.archiveOnly?'<p role="status" class="ms-wide ms-callout">Yayımlanan son kontrole erişilemedi. Yalnızca 2023 Q1 – 2026 Q3 arşivi gösteriliyor.</p>':''}
      ${body[state.view]()}
    </div>`;
    if (expanded && section.querySelector('.ms-references details')) section.querySelector('.ms-references details').open=true;
    if (state.view==='goals') window.MarketPulseGoals.render(section.querySelector('#ms-goals-area'),r,historyTo(r));
    if (state.view==='strategy' && !offline && !data.archiveOnly) events(r,version);
    if (state.view==='archive' && data.admin) window.MarketPulseReview.render(section.querySelector('#ms-review'),data.admin,async()=>{
      const next=await api('reports');
      if(!next.admin) throw new Error('Review unavailable');
      const panel=section.querySelector('#ms-review');
      const latest=reports.at(-1).key;
      load(next);
      if (latest!==reports.at(-1).key) {
        state.year=reports.at(-1).year;
        state.quarter=reports.at(-1).id;
      }
      if(panel && state.view==='archive'){
        render();
        section.querySelector('#ms-review').replaceWith(panel);
      }
      return next.admin;
    });
    const plot=section.querySelector('.ms-track-scroll');
    if(plot)plot.scrollLeft=plot.scrollWidth;
  }
  section.addEventListener('change',e=>{
    const key=e.target.dataset.msSelect;
    if (!key) return;
    if (key==='year') {
      state.year=Number(e.target.value);
      if (!yearRows().some(r=>r.id===state.quarter)) state.quarter=yearRows().at(-1).id;
    } else state.metric=e.target.value;
    render();
    section.querySelector(`[data-ms-select="${key}"]`).focus({preventScroll:true});
  });
  section.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-ms-download')) return download();
    const {viewMs, jump, msKey, msValue}=button.dataset;
    let focus;
    if(viewMs) {
      state.view=viewMs;
      focus='[aria-current="page"]';
    } else if(jump) {
      const r=byKey(jump);
      state.year=r.year;state.quarter=r.id;
      if(state.view==='archive') state.view='summary';
      focus='[data-ms-key="quarter"][aria-pressed=true]';
    } else if(msKey && state[msKey]!==msValue) {
      state[msKey]=msValue;
      if(msKey==='isp') {
        // Keep the tapped control and Chrome's scroll anchor in the document.
        const card=button.closest('.ms-isp');
        for(const option of card.querySelectorAll('[data-ms-key="isp"]')) {
          option.setAttribute('aria-pressed',String(option===button));
        }
        const report=byKey(`${state.year}-${state.quarter}`);
        card.querySelector('.ms-isp-results').innerHTML=ispResults(report,reports[reports.indexOf(report)-1]);
        return;
      }
      focus=`[data-ms-key="${msKey}"][aria-pressed=true]`;
    } else return;
    render();
    section.querySelector(focus)?.focus({preventScroll:!jump});
  });
  window.MarketPulseShare = {
    activate() {
      if(section.querySelector('.ms-layout'))return;
      if(offline){load(window.MarketPulseBthk);render();return}
      section.textContent='BTHK raporları yükleniyor…';
      return request ||= api('reports').then(value=>{load(value);render()}).catch(()=>{
        section.innerHTML='<button type="button" class="btn">BTHK verileri yüklenemedi. Tekrar dene</button>';
        section.querySelector('button').onclick=()=>window.MarketPulseShare.activate();
      }).finally(()=>{request=null});
    }
  };
})();
