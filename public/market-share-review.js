(() => {
  let running = false;
  const isAdmin = () => (!window.MarketPulseAccess || window.MarketPulseAccess.isAdmin()) &&
    (!document.documentElement.dataset.userRole || document.documentElement.dataset.userRole === 'admin');
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
  const fmt = (v, digits = 0) => Number.isFinite(v) ? v.toLocaleString('tr-TR', {
    minimumFractionDigits:digits, maximumFractionDigits:digits
  }) : '—';
  const date = value => {
    if (!value || !Number.isFinite(Date.parse(value))) return '—';
    return new Date(value).toLocaleString('tr-TR', {
      dateStyle:'short', timeStyle:'short', timeZone:'Asia/Famagusta'
    });
  };
  function pdf(raw) {
    try {
      const url = new URL(raw);
      if (url.origin === 'https://www.bthk.org' && !url.username && !url.password &&
          /^\/Documents\/raporlar\/pazar-verileri-sektorel-raporlar\/.+\.pdf$/i.test(url.pathname)) {
        url.hash = '';
        return url.href;
      }
    } catch { /* Do not link unrecognized sources. */ }
    return '';
  }
  function link(url, label, page) {
    if (!url || (page !== undefined && !Number.isSafeInteger(page))) return label;
    const href = url + (page > 0 ? `#page=${page}` : '');
    return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}${page > 0 ? ` · s. ${page}` : ''} ↗</a>`;
  }

  const pairs = [
    ['active', 'Aktif hat', 'mobile', 0],
    ['registered', 'Kayıtlı hat', 'mobile', 0],
    ['arpu', 'Aylık gelir / hat (TL)', 'arpu', 2],
    ['postpaidLoss', 'Faturalı kayıp (%)', 'loss', 1],
    ['prepaidLoss', 'Ön ödemeli kayıp (%)', 'loss', 1]
  ];
  const totals = [
    ['ports','Numara taşıma', 'ports'],
    ['mobileSales','Mobil net satış (TL)', 'mobileSales'],
    ['previousMobileSales','Önceki dönem mobil net satış (TL)', 'mobileSales'],
    ['ispSales','İSS geliri (TL)', 'ispSales']
  ];
  const columns = [['subscribers','Abone payı (%)'],['revenue','Gelir payı (%)']];
  function complete(item, url) {
    const r = item.report;
    return item.status === 'pending' && Array.isArray(item.issues) && !item.issues.length &&
      /^20\d{2}-Q[1-4]$/.test(item.key) && /^[a-f0-9]{64}$/.test(item.hash) &&
      url && r?.key === item.key && url === pdf(r.url) &&
      pairs.every(([k]) => Array.isArray(r[k]) && r[k].length === 2 && r[k].every(Number.isFinite)) &&
      totals.every(([k]) => Number.isFinite(r[k])) &&
      columns.every(([k]) => r[k] && Object.values(r[k]).length === 11 && Object.values(r[k]).every(Number.isFinite));
  }
  function figures(r, url) {
    const pageLink = (label, key) => link(url, label, r.pages?.[key]);
    const mobile = [...pairs, ['postpaidMix','Faturalı oranı (%)','mix',1]];
    const market = [...totals, ['netPorts','KKTCELL net taşıma (yaklaşık)','ports']];
    return `<p>${esc(r.period)} ${esc(r.year)} · ${esc(r.published)} yayını</p>
      <div class="msr-tables">
        <div>
          <table><thead><tr><th>Mobil göstergeler</th><th>KKTCELL</th><th>Telsim</th></tr></thead>
          <tbody>${mobile.map(([key,label,page,d]) => `<tr><th scope="row">${pageLink(label,page)}</th>
            <td>${fmt(r[key]?.[0],d)}</td><td>${fmt(r[key]?.[1],d)}</td></tr>`).join('')}</tbody></table>
          <table><thead><tr><th>Pazar toplamları</th><th>Değer</th></tr></thead>
          <tbody>${market.map(([key,label,page]) => `<tr><th scope="row">${pageLink(label,page)}</th>
            <td>${fmt(r[key])}</td></tr>`).join('')}</tbody></table>
        </div>
        <div class="msr-shares">${columns.map(([key,label]) => `<table>
          <thead><tr><th>İSS</th><th>${pageLink(label,'isp')}</th></tr></thead>
          <tbody>${Object.entries(r[key] || {}).map(([name,value]) =>
            `<tr><th scope="row">${esc(name)}</th><td>${fmt(value,1)}</td></tr>`).join('')}</tbody>
        </table>`).join('')}</div>
      </div>${r.postpaidMix == null || r.netPorts == null ?
        '<p>“—” işaretli ek gösterge doğrulanamadı. Bu değer raporda boş kalacak.</p>' : ''}`;
  }
  function review(item, index, admin) {
    const url = pdf(item.url);
    const valid = complete(item,url);
    const ai = admin.ai ? ' OpenAI’a analiz için toplu verilerin iletilmesini kabul ediyorum.' : '';
    const notify = admin.notify ? ' Rapor özetinin tanımlı alıcılara e-postayla gönderilmesini onaylıyorum.' : '';
    return `<details class="msr-item">
      <summary>${esc(item.key)} · ${valid ? 'Onay bekliyor' : 'Onaylanamaz'}</summary>
      <div class="msr-source">${url ? link(url,'Kaynak PDF') : 'Kaynak bağlantısı geçersiz'}<span>PDF sürümü ${esc(item.hash?.slice(0,12))}</span></div>
      ${valid ? '' : `<div class="msr-issues">${item.issues?.length ?
        item.issues.map(issue=>`<p>${esc(issue)}</p>`).join('') :
        'Kaynak veya rapor verileri doğrulanamadı. Yeniden kontrol edin.'}</div>`}
      ${item.report ? figures(item.report,url) : ''}
      ${valid ? `<label class="msr-confirm"><input type="checkbox" data-confirm="${index}">
        <span>${esc(item.key)} değerlerini PDF ile karşılaştırdım. Bu sürümün tüm kullanıcılara yayımlanmasını onaylıyorum.${ai}${notify}</span></label>` : ''}
      <button type="button" class="msr-primary" data-approve="${index}" ${valid ? '' : 'data-invalid'} disabled>
        ${valid && admin.notify ? 'Onayla, yayımla ve e-posta gönder' : 'Onayla ve yayımla'}</button>
    </details>`;
  }
  function lastCheck(latest) {
    if (!latest) return 'Henüz kontrol kaydı yok.';
    const output = latest.output;
    const result = latest.state === 'ok' && output
      ? `Tamamlandı · ${fmt(output.checked)} PDF kontrol edildi · ${fmt(output.staged)} yeni kayıt`
      : latest.state === 'working' ? 'Kontrol başlatıldı, sonuç bekleniyor.' : 'Kontrol tamamlanamadı.';
    return `Son kontrol · ${date(latest.started_at)} · ${result}`;
  }
  function outcome(result, approval) {
    if (!approval) return result.recent ? 'Son 10 dakika içinde kontrol başlatıldı.' :
      'BTHK kontrolü tamamlandı.';
    const parts = ['Rapor yayımlandı.'];
    if (result.analysis === 'ok') parts.push('Yapay zekâ analizi hazır.');
    if (result.analysis === 'error') parts.push('Yapay zekâ analizi oluşturulamadı.');
    if (result.email === 'ok') parts.push('E-posta gönderildi.');
    if (result.email === 'unknown') parts.push('E-posta gönderimi doğrulanamadı. Tekrar gönderim yapılmadı.');
    if (result.incomplete) parts.push('Ek işlemlerin sonuçları doğrulanamadı.');
    return parts.join(' ');
  }

  // refresh() reloads the archive and returns the new snapshot.admin without
  // replacing #ms-review. Throw if a fresh admin snapshot cannot be obtained.
  function render(container, admin, refresh, message = '') {
    container.replaceChildren();
    if (!admin || !isAdmin() || !Array.isArray(admin.queue)) return;
    container.innerHTML = `<article class="ms-panel msr-panel" data-admin-only>
      <div class="ms-head"><h2>Yayın onayı</h2>
        <div class="msr-actions"><button type="button" data-review="refresh">Listeyi yenile</button>
          <button type="button" class="msr-primary" data-review="check">Şimdi kontrol et</button></div>
      </div>
      <div class="msr-options">
        <span>Günlük kontrol <b>${admin.auto ? '09:15 · Asia/Famagusta' : 'Kapalı'}</b></span>
        <span>Yapay zekâ <b>${admin.ai ? 'Açık' : 'Kapalı'}</b></span>
        <span>E-posta <b>${admin.notify ? 'Açık' : 'Kapalı'}</b></span>
      </div>
      <p>${lastCheck(admin.latest)}</p>
      <div role="status" class="msr-status">${esc(message)}</div>
      ${admin.queue.length ? admin.queue.map((item,i)=>review(item,i,admin)).join('') : '<p>İncelenecek rapor yok.</p>'}
    </article>`;
    const root = container.firstElementChild;
    const status = root.querySelector('[role=status]');
    root.addEventListener('change', event => {
      if (!event.target.matches('[data-confirm]')) return;
      const button = event.target.closest('details').querySelector('[data-approve]');
      button.disabled = running || !event.target.checked || button.hasAttribute('data-invalid');
    });
    root.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button || button.disabled || running || !isAdmin()) return;
      const action = button.dataset.review;
      const approval = button.hasAttribute('data-approve');
      const item = admin.queue[button.dataset.approve];
      if (approval && (!button.closest('details').querySelector('[data-confirm]')?.checked ||
          !complete(item,pdf(item.url)))) return;
      running = true;
      root.querySelectorAll('button,input').forEach(el => {el.disabled = true;});
      status.textContent = approval ? 'Rapor yayımlanıyor…' : 'Kontrol ediliyor…';
      let notice = '';
      try {
        if (approval || action === 'check') {
          const endpoint = approval ? `${item.key}/approve` : 'check';
          const response = await fetch('/api/bthk/' + endpoint, {
            method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error',
            headers:{'Content-Type':'application/json'}, body:JSON.stringify(approval ? {hash:item.hash,ai:admin.ai,notify:admin.notify} : {})
          });
          if (!response.ok) throw Object.assign(new Error(), {status:response.status});
          const result = await response.json();
          if (approval ? result.approved !== true : !result.recent && !Number.isInteger(result.checked)) throw new Error();
          notice = outcome(result,approval);
        }
      } catch (e) {
        if ([401,403].includes(e.status)) notice = 'Yönetici oturumu gerekli. Yeniden giriş yapın.';
        else if (e.status === 409) notice = 'Sürüm veya dönem değişti. Güncel raporu yeniden inceleyin.';
        else if (e.status === 429) notice = 'İstek sınırına ulaşıldı. Daha sonra tekrar deneyin.';
        else notice = approval ? 'Yayın sonucu doğrulanamadı. Yeniden onaylamadan önce listeyi kontrol edin.' :
          'BTHK kontrolü tamamlanamadı.';
      }
      try {
        const next = await refresh();
        if (!Array.isArray(next?.queue)) throw new Error();
        if (root.parentNode === container) render(container,next,refresh,notice || 'Liste yenilendi.');
      } catch {
        status.textContent = `${notice} Liste yenilenemedi. Tekrar yenileyin.`.trim();
        root.querySelector('[data-review="refresh"]').disabled = false;
      } finally { running = false; }
    });
  }
  window.MarketPulseReview = {render};
})();
