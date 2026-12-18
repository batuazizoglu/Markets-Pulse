(() => {
  const n = (value, digits = 0) => value.toLocaleString('tr-TR', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  });
  const targets = {mobile:55, isp:22};
  const active = r => r.active?.length === 2 && r.active.every(v => Number.isSafeInteger(v) && v >= 0)
    && r.active[0] + r.active[1] > 0;
  const shares = {
    mobile: r => active(r) ? 100 * r.active[0] / (r.active[0] + r.active[1]) : null,
    isp: r => r.subscribers?.Lifecell
  };
  const quarter = r => {
    const m = /^(\d{4})-Q([1-4])$/.exec(r.key || `${r.year}-${r.id}`);
    return m ? Number(m[1]) * 4 + Number(m[2]) - 1 : NaN;
  };
  function estimate(report, history, key, gap) {
    if (gap <= 0) return 'Seçili dönemde hedefe ulaşıldı.';
    const current = quarter(report);
    const values = [shares[key](report)];
    for (let i = 1; i <= 4; i++) {
      const row = history.find(r => quarter(r) === current - i);
      if (!row || !Number.isFinite(shares[key](row))) break;
      values.push(shares[key](row));
    }
    const periods = values.length - 1;
    if (periods < 2) return 'Hedef tarihi için art arda en az üç çeyrek gerekli.';
    const pace = (values[0] - values.at(-1)) / periods;
    if (pace <= 0) return `Son ${periods} çeyrekte ortalama artış yok. Hedef tarihi hesaplanamadı.`;
    const steps = Math.ceil(gap / pace - 1e-10);
    const end = current + steps;
    const when = steps > 12 ? 'hedefe ulaşmak üç yıldan uzun sürer' :
      `hedefe ${Math.floor(end / 4)} Q${end % 4 + 1} döneminde ulaşılabilir`;
    return `Son ${periods} çeyrekteki ortalama ${n(pace, 2)} puanlık artış sürerse ${when}.`;
  }

  const field = (key, label, value, mode = 'decimal') => `<label>${label}
    <input type="text" inputmode="${mode}" data-goal="${key}" value="${value}" autocomplete="off"></label>`;
  function card(key, label, share) {
    return `<article class="ms-panel msg-goal">
      <div class="msg-title">
        <div><h2>${label}</h2><strong>${Number.isFinite(share) ? '%' + n(share, 2) : '—'}</strong></div>
        ${field(key, 'Hedef (%)', String(targets[key]).replace('.', ','))}
      </div>
      <div class="msg-track" aria-hidden="true"><i data-progress="${key}"></i></div>
      <div role="status"><div class="msg-line"><b data-result="${key}-gap"></b><span data-result="${key}-progress"></span></div>
        <p data-result="${key}-estimate"></p></div>
    </article>`;
  }
  function render(container, report, history = []) {
    if (!active(report)) {
      container.textContent = 'Seçili dönemin aktif hat sayıları eksik. Simülasyon yapılamıyor.';
      return;
    }
    const [a, b] = report.active;
    container.innerHTML = `<div class="msg-grid">
      ${card('mobile', 'KKTCELL · Aktif hat payı', shares.mobile(report))}
      ${card('isp', 'Lifecell · Abone payı', shares.isp(report))}
      <article class="ms-panel msg-inputs">
        <div class="ms-head"><h2>Mobil hat senaryosu</h2><button type="button" data-preset="reset">Sıfırla</button></div>
        <p>Seçili çeyreğin sonuna göre net hat değişimini girin. Kayıplar için eksi işareti kullanın.</p>
        <div class="msg-fields">
          ${field('kktcell', 'KKTCELL', 0, 'text')}
          ${field('telsim', 'Telsim', 0, 'text')}
        </div>
        <div class="msg-presets">
          <button type="button" data-preset="kktcell">KKTCELL +10.000</button>
          <button type="button" data-preset="telsim">Telsim +15.000</button>
          <button type="button" data-preset="both">İkisi birlikte</button>
        </div>
        <details>
          <summary>Abone kaybını azaltmanın etkisi</summary>
          <p>KKTCELL’de seçtiğiniz hat grubunun kayıp oranındaki düşüşü puan olarak girin. Net değişime zaten dahil olan hatları tekrar eklemeyin.</p>
          <div class="msg-fields">
            ${field('basis', 'Gruptaki aktif hat', a, 'numeric')}
            ${field('retained', 'Düşüş (puan)', 0)}
          </div>
          <p>Hesap, gruptaki hat sayısının puan farkıyla çarpılıp 100’e bölünmesine dayanır. Sonuç en yakın tam hatta yuvarlanır.</p>
        </details>
      </article>
      <article class="ms-panel msg-output">
        <h2>Senaryoda KKTCELL payı</h2>
        <div role="status">
          <p class="msg-error" data-result="error"></p>
          <div data-scenario>
            <div class="msg-line"><strong data-result="projection"></strong><span data-result="change"></span></div>
            <div class="msg-track" aria-hidden="true"><i data-progress="projection"></i></div>
            <div class="msg-line"><span data-result="kktcell"></span><span data-result="telsim"></span></div>
            <p data-result="extra"></p>
            <p data-result="remaining"></p>
          </div>
        </div>
        <div class="msg-needed" role="status">
          <h3 data-result="required"></h3>
          <div class="msg-line"><span>Sabit pazarda Telsim’den geçiş</span><b data-result="transfer"></b></div>
          <div class="msg-line"><span>Telsim sabitken yeni hat</span><b data-result="growth"></b></div>
        </div>
      </article>
      <p class="msg-note">Senaryolar ve hedef tarihleri varsayımsaldır. Hedef tarihi, seçili döneme kadar en fazla dört çeyreğin ortalama puan değişimine dayanır. Değişiklikler rapor verilerine kaydedilmez.</p>
    </div>`;
    const root = container.firstElementChild;
    const input = k => root.querySelector(`[data-goal="${k}"]`);
    const show = (k, text) => { root.querySelector(`[data-result="${k}"]`).textContent = text; };
    const bar = (k, value) => { root.querySelector(`[data-progress="${k}"]`).style.width = Math.min(value,100) + '%'; };
    function read(k, min, max, integer = false) {
      const el = input(k), raw = el.value.trim().replace('−', '-');
      const valid = integer ? /^[+-]?\d+$/ : /^\d+(?:[,.]\d{1,2})?$/;
      const value = valid.test(raw) ? Number(raw.replace(',', '.')) : NaN;
      const ok = value >= min && value <= max;
      el.setAttribute('aria-invalid', String(!ok));
      return ok ? value : null;
    }
    function updateGoal(key) {
      const current = shares[key](report), target = read(key, .01, 99.99);
      const valid = target !== null && Number.isFinite(current);
      if (target !== null) targets[key] = target;
      const gap = target - current;
      const progress = valid ? 100 * current / target : 0;
      bar(key, progress);
      show(key + '-progress', valid ? `Gerçekleşme %${n(progress, 1)}` : '');
      show(key + '-gap', valid ? `${n(Math.abs(gap), 2)} puan ${gap < 0 ? 'üzerinde' : 'kaldı'}` :
        target === null ? '0,01 ile 99,99 arasında bir hedef girin.' : 'Bu çeyrekte pay açıklanmadı.');
      show(key + '-estimate', valid ? estimate(report, history, key, gap) : '');
      return target;
    }
    function update() {
      const target = updateGoal('mobile');
      updateGoal('isp');
      // Compare integer basis points to eliminate floating-point off-by-one errors.
      const bp = Math.round(target * 100);
      const deficit = Math.max(0, bp * (a + b) - 10000 * a);
      show('required', target ? `Mevcut paydan %${n(target,2)} hedefine` : 'Mobil hedef bekleniyor');
      show('transfer', target ? `${n(Math.ceil(deficit / 10000))} hat` : '—');
      show('growth', target ? `${n(Math.ceil(deficit / (10000 - bp)))} hat` : '—');

      const gain = read('kktcell', -a, 99999999, true);
      const rival = read('telsim', -b, 99999999, true);
      const basis = read('basis', a ? 1 : 0, a, true);
      const reduction = read('retained', 0, 100);
      const extra = Math.round(basis * Math.round(reduction * 100) / 10000);
      const x = a + gain + extra, y = b + rival;
      let error = '';
      if (gain === null || rival === null) error = 'Tam sayı girin. Azalış mevcut hat sayısını aşamaz, artış en fazla 99.999.999 olabilir.';
      else if (basis === null || reduction === null) error = `Grup büyüklüğü ${a ? 1 : 0}–${n(a)} hat, düşüş ise 0–100 puan olmalı.`;
      else if (!x && !y) error = 'Toplam hat sayısı sıfırken pay hesaplanamaz.';
      show('error', error);
      root.querySelector('[data-scenario]').hidden = Boolean(error);
      if (error) return;
      const projected = 100 * x / (x + y);
      const change = projected - shares.mobile(report);
      show('projection', `%${n(projected, 2)}`);
      show('change', `${change > 0 ? '+' : ''}${n(change, 2)} puan`);
      bar('projection', projected);
      show('kktcell', `KKTCELL ${n(x)}`);
      show('telsim', `Telsim ${n(y)}`);
      show('extra', `Toplam ${n(x+y)} aktif hat · Ek korunan ${n(extra)} hat`);
      show('remaining', !target ? '' : projected >= target ? 'Senaryoda hedefe ulaşılıyor.' :
        `Senaryoda hedefe ${n(target - projected, 2)} puan kalıyor.`);
    }
    root.addEventListener('input', update);
    root.addEventListener('click', event => {
      const type = event.target.closest('[data-preset]')?.dataset.preset;
      if (!type) return;
      input('kktcell').value = type === 'kktcell' || type === 'both' ? 10000 : 0;
      input('telsim').value = type === 'telsim' || type === 'both' ? 15000 : 0;
      if (type === 'reset') {
        input('basis').value = a;
        input('retained').value = 0;
      }
      update();
    });
    update();
  }
  window.MarketPulseGoals = {render};
})();
