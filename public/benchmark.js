const bmStyle=document.createElement('style');
bmStyle.textContent=`
#benchmark-section{scroll-margin-top:90px}.bm-headline{display:flex;justify-content:space-between;gap:12px;align-items:end;margin-bottom:10px}.bm-headline h2{margin:0;font-size:16px}.bm-headline p{margin:2px 0 0;color:var(--muted);font-size:12px}.bm-tabs{display:flex;gap:6px;overflow:auto;padding:2px 0 10px;scrollbar-width:none}.bm-tabs::-webkit-scrollbar{display:none}.bm-tab{white-space:nowrap;border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:7px 10px;font-size:10px;font-weight:850;color:var(--muted);cursor:pointer}.bm-tab.active{background:var(--navy);border-color:var(--navy);color:#fff}.bm-score-title{display:flex;justify-content:space-between;align-items:center;gap:10px;margin:1px 0 8px}.bm-score-title b{font-size:12px}.bm-score-title span{font-size:9px;color:var(--muted)}.bm-score-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-bottom:12px}.bm-score-card{appearance:none;text-align:left;border:1px solid var(--line);background:var(--surface);border-radius:13px;padding:11px;box-shadow:var(--shadow);cursor:pointer;min-width:0}.bm-score-card:hover{border-color:#cbd5e1}.bm-score-card.active{outline:2px solid var(--navy);outline-offset:1px}.bm-score-card .seg{display:block;font-size:9px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bm-score-main{display:flex;align-items:baseline;gap:3px;margin-top:5px}.bm-score-main strong{font-size:25px;line-height:1}.bm-score-main small{font-size:9px;color:var(--muted)}.bm-score-level{display:block;margin-top:5px;font-size:9px;font-weight:900}.bm-score-meta{display:block;margin-top:3px;font-size:8px;color:var(--muted)}.bm-score-trend{display:block;margin-top:5px;font-size:9px;font-weight:850}.bm-score-trend.up{color:var(--good)}.bm-score-trend.down{color:var(--bad)}.bm-score-trend.flat{color:var(--muted)}.bm-score-card.strong .bm-score-main strong,.bm-score-card.strong .bm-score-level{color:var(--good)}.bm-score-card.balanced .bm-score-main strong,.bm-score-card.balanced .bm-score-level{color:var(--warn)}.bm-score-card.weak .bm-score-main strong,.bm-score-card.weak .bm-score-level{color:var(--bad)}.bm-score-card.empty .bm-score-main strong,.bm-score-card.empty .bm-score-level{color:var(--muted)}.bm-trend{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);margin-bottom:12px;overflow:hidden}.bm-trend-head{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)}.bm-trend-head b{font-size:12px}.bm-trend-sub{font-size:9px;color:var(--muted);margin-top:2px}.bm-horizons{display:flex;gap:5px}.bm-horizon{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:5px 8px;font-size:9px;font-weight:850;cursor:pointer}.bm-horizon.active{background:var(--navy);border-color:var(--navy);color:#fff}.bm-trend-body{display:grid;grid-template-columns:minmax(0,1fr) 150px;gap:12px;align-items:center;padding:12px 14px}.bm-chart{min-height:128px;background:var(--surface2);border:1px solid var(--line);border-radius:10px;display:flex;align-items:center;justify-content:center;overflow:hidden}.bm-chart svg{width:100%;height:128px;display:block}.bm-trend-stat{border-left:1px solid var(--line);padding-left:12px}.bm-trend-stat span{display:block;font-size:9px;color:var(--muted);text-transform:uppercase;font-weight:800}.bm-trend-stat strong{display:block;font-size:24px;margin-top:3px}.bm-trend-stat strong.up{color:var(--good)}.bm-trend-stat strong.down{color:var(--bad)}.bm-trend-stat small{display:block;color:var(--muted);font-size:9px;line-height:1.4;margin-top:5px}.bm-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}.bm-kpi{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);padding:14px}.bm-kpi span{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:800}.bm-kpi strong{display:block;font-size:23px;margin-top:5px}.bm-kpi.good strong{color:var(--good)}.bm-kpi.bad strong{color:var(--bad)}.bm-kpi.warn strong{color:var(--warn)}.bm-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(300px,.75fr);gap:12px}.bm-panel{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);overflow:hidden}.bm-panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 15px;border-bottom:1px solid var(--line)}.bm-status{font-size:10px;color:var(--muted)}.bm-table-wrap{overflow:auto;max-height:650px}.bm-table{width:100%;border-collapse:collapse;min-width:1120px}.bm-table th,.bm-table td{padding:10px 11px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle;font-size:11px}.bm-table th{position:sticky;top:0;background:var(--surface2);color:var(--muted);font-size:9px;text-transform:uppercase;letter-spacing:.05em;z-index:2}.bm-pos{display:inline-flex;padding:4px 7px;border-radius:999px;font-size:9px;font-weight:900}.bm-pos.ours{background:var(--goodbg);color:var(--good)}.bm-pos.theirs{background:var(--badbg);color:var(--bad)}.bm-pos.parity{background:var(--warnbg);color:var(--warn)}.bm-gap.good{color:var(--good);font-weight:800}.bm-gap.bad{color:var(--bad);font-weight:800}.bm-source-list{padding:12px 14px}.bm-source{padding:10px 0;border-bottom:1px solid var(--line)}.bm-source:last-child{border-bottom:0}.bm-source-top{display:flex;justify-content:space-between;gap:8px}.bm-source b{font-size:12px}.bm-source small{display:block;color:var(--muted);margin-top:3px}.bm-actions{padding:12px 14px;border-top:1px solid var(--line);background:var(--surface2);font-size:10px;color:var(--muted)}.bm-mobile{display:none;padding:10px}.bm-card{border:1px solid var(--line);border-radius:12px;padding:13px;margin-bottom:9px}.bm-card-top{display:flex;justify-content:space-between;gap:10px}.bm-card h3{margin:0;font-size:13px}.bm-vs{display:grid;grid-template-columns:1fr 24px 1fr;gap:7px;align-items:center;margin-top:10px}.bm-side{background:var(--surface2);border-radius:9px;padding:9px}.bm-side span{display:block;font-size:9px;color:var(--muted);text-transform:uppercase}.bm-side b{display:block;font-size:11px;margin-top:2px}.bm-versus{text-align:center;color:var(--muted);font-size:9px}.bm-rec{margin-top:9px;padding:8px 9px;background:var(--surface2);border-radius:8px;font-size:10px;color:var(--ink)}.bm-refresh{border:1px solid var(--line);background:var(--surface);border-radius:8px;padding:6px 9px;font-size:10px;font-weight:800;cursor:pointer}.bm-badges{display:flex;gap:4px;flex-wrap:wrap;margin-top:5px}.bm-badge{font-size:8px;font-weight:850;padding:3px 5px;border-radius:999px;background:var(--surface2);color:var(--muted)}.bm-seg-summary{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;padding:10px 14px;border-bottom:1px solid var(--line);background:var(--surface2)}.bm-seg-mini{padding:8px;border:1px solid var(--line);border-radius:9px;background:var(--surface)}.bm-seg-mini span{display:block;font-size:8px;color:var(--muted);text-transform:uppercase}.bm-seg-mini b{display:block;font-size:14px;margin-top:3px}.bm-method{padding:10px 14px;background:var(--surface2);border-top:1px solid var(--line);font-size:9px;line-height:1.5;color:var(--muted)}
.bm-coverage{padding:12px 14px;margin:0 0 14px;border-left:3px solid var(--warn);border-radius:8px;background:var(--warnbg);color:var(--ink);font-size:12px;line-height:1.55}.bm-coverage strong{display:block}
@media(max-width:1100px){.bm-score-grid{grid-template-columns:repeat(3,1fr)}}
@media(max-width:1000px){.bm-grid{grid-template-columns:1fr}.bm-kpis{grid-template-columns:repeat(2,1fr)}.bm-seg-summary{grid-template-columns:repeat(3,1fr)}}
@media(max-width:720px){.bm-headline{align-items:flex-start}.bm-headline p{display:none}.bm-table-wrap{display:none}.bm-mobile{display:block}.bm-kpis{gap:8px}.bm-kpi{padding:12px}.bm-kpi strong{font-size:19px}.bm-seg-summary{grid-template-columns:repeat(2,1fr)}.bm-score-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.bm-score-card{padding:10px}.bm-score-main strong{font-size:22px}.bm-score-title span{display:none}.bm-trend-body{grid-template-columns:1fr}.bm-trend-stat{border-left:0;border-top:1px solid var(--line);padding-left:0;padding-top:10px}.bm-trend-head{align-items:flex-start;flex-direction:column}.bm-chart{min-height:115px}.bm-chart svg{height:115px}}
`;
document.head.appendChild(bmStyle);

function bmEsc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
function bmNum(v,s=''){return v==null||Number.isNaN(Number(v))?'—':`${Number(v).toLocaleString('tr-TR',{maximumFractionDigits:2})}${s}`}
function bmGap(v,s=''){if(v==null)return '<span>—</span>';const n=Number(v);return `<span class="bm-gap ${n>=0?'good':'bad'}">${n>0?'+':''}${n.toLocaleString('tr-TR',{maximumFractionDigits:1})}${s}</span>`}
function bmPos(p){return p==='KKTCELL_ADVANTAGE'?'<span class="bm-pos ours">KKTCELL AVANTAJ</span>':p==='TELSIM_ADVANTAGE'?'<span class="bm-pos theirs">TELSIM AVANTAJ</span>':p==='PARITY'?`<span class="bm-pos parity">${bmIsAdmin()?'PARİTE':'DENGELİ'}</span>`:'<span class="bm-pos">—</span>'}
function bmBadge(v){return v&&v!=='Genel'?`<span class="bm-badge">${bmEsc(v)}</span>`:''}
function bmScoreClass(x){if(x?.score==null)return'empty';if(x.score>=60)return'strong';if(x.score>=45)return'balanced';return'weak'}
function bmTrendKey(segment){return segment==='Tümü'?'Toplam':segment}
function bmTrendFor(segment){return bmHistory?.trends?.[bmTrendKey(segment)]||null}
function bmTrendDelta(segment,days=7){return bmTrendFor(segment)?.deltas?.[`${days}d`]??null}
function bmTrendLabel(delta){if(delta==null)return`<span class="bm-score-trend flat">${bmIsAdmin()?'Yeni motor tarihçesi':'Geçmiş veri birikiyor'}</span>`;if(delta>0)return`<span class="bm-score-trend up">↑ +${delta} puan / 7g</span>`;if(delta<0)return`<span class="bm-score-trend down">↓ ${delta} puan / 7g</span>`;return'<span class="bm-score-trend flat">→ 0 puan / 7g</span>'}

let bmData=null,bmHistory=null,bmSegment='Tümü',bmTrendDays=7;
function bmIsAdmin(){return window.MarketPulseAccess?.isAdmin?.()===true}
async function bmReady(){try{await window.MarketPulseAccess?.ready}catch{}}
function bmScoreLevel(score){return !bmIsAdmin()&&score?.score==null?'VERİ YETERSİZ':score?.level||'VERİ YETERSİZ'}
function bmScoreNote(score){
  if(bmIsAdmin())return score?.rationale||'Karşılaştırılabilir veri yok.';
  if(score?.score==null)return 'Skor için yeterli karşılaştırılabilir ürün yok.';
  return score?.confidence==='DÜŞÜK'?'Bu skor sınırlı sayıda karşılaştırmaya dayanıyor.':'';
}
function bmSourceLink(product){
  const candidate=product?.product_url||product?.source_url;if(!candidate)return '';
  try{const url=new URL(candidate,product?.source_url||(product?.product_url?'https://www.kktcell.com':window.location.origin));if(!['http:','https:'].includes(url.protocol))return '';return `<a href="${bmEsc(url.href)}" target="_blank" rel="noopener">Resmi sayfa ↗</a>`}catch{return ''}
}
function bmAllowances(product){return [bmNum(product?.effective_data_gb,' GB'),product?.minutes!=null?bmNum(product.minutes,' dk'):null,product?.sms!=null?bmNum(product.sms,' SMS'):null,product?.validity_days!=null?bmNum(product.validity_days,' gün'):null].filter(Boolean).join(' • ')}
function updateBenchmarkHeading(){
  const admin=bmIsAdmin(),section=document.getElementById('benchmark-section');
  const nav=document.querySelector('.section-nav a[href="#benchmark-section"]');if(nav)nav.textContent=admin?'Benchmark':'Ürün karşılaştırma';
  if(!section)return;
  section.querySelector('.bm-headline h2').textContent=admin?'Comparable Product Engine v2.4':'Ürün karşılaştırma';
  section.querySelector('.bm-headline p').textContent=admin?'Ürün ailesi, segment ve yönetici kararlarına göre eşleştirme':'Telsim ve KKTCELL paketlerini karşılaştırın';
  const refresh=section.querySelector('.bm-refresh');refresh.textContent=admin?"KKTCELL’i Yenile":'Yenile';refresh.onclick=()=>loadBenchmark(bmIsAdmin());
}

async function installBenchmark(){
  await bmReady();
  const nav=document.querySelector('.section-nav');
  if(nav&&!nav.querySelector('a[href="#benchmark-section"]')) nav.insertAdjacentHTML('beforeend','<a href="#benchmark-section">Benchmark</a>');
  if(document.getElementById('benchmark-section')){updateBenchmarkHeading();return}
  const anchor=document.getElementById('overview');
  if(!anchor){setTimeout(installBenchmark,250);return}
  anchor.insertAdjacentHTML('beforebegin',`<section id="benchmark-section" class="section"><div class="bm-headline"><div><h2>Ürün karşılaştırma</h2><p>Telsim ve KKTCELL paketlerini karşılaştırın</p></div><button class="bm-refresh">Yenile</button></div><div id="bmTabs" class="bm-tabs"></div><div id="bmBox" class="empty">Karşılaştırma hazırlanıyor…</div></section>`);
  updateBenchmarkHeading();
  loadBenchmark(false);
}

async function loadBenchmark(force=false){
  await bmReady();
  const box=document.getElementById('bmBox');if(!box)return;
  try{
    const r=await fetch('/api/benchmark'+(force&&bmIsAdmin()?'?refresh=1':''),{cache:'no-store'});
    if(!r.ok)throw new Error(await r.text());
    bmData=await r.json();
    try{
      const h=await fetch('/api/benchmark-history?days=90',{cache:'no-store'});
      bmHistory=h.ok?await h.json():null;
    }catch{bmHistory=null}
    renderBenchmark(bmData);
  }catch(e){console.error(e);box.innerHTML='<div class="empty">Karşılaştırma bilgileri şu anda alınamıyor. Lütfen daha sonra yeniden deneyin.</div>'}
}

function setBmSegment(segment){bmSegment=segment;renderBenchmark(bmData)}
function setBmTrendDays(days){bmTrendDays=Number(days)||7;renderBenchmark(bmData)}

function renderScoreCards(d){
  const scores=d.segment_scores||[];
  const overall=d.overall_score;
  return `<div class="bm-score-title"><b>${bmIsAdmin()?'Competitive Position Score':'Rekabet skoru'}</b><span>Genel pazar: ${overall?.score==null?'—':overall.score+'/100'} • ${bmEsc(bmScoreLevel(overall))} • Güven ${bmEsc(overall?.confidence||'DÜŞÜK')}</span></div><div class="bm-score-grid">${scores.map(x=>`<button class="bm-score-card ${bmScoreClass(x)} ${bmSegment===x.segment?'active':''}" onclick="setBmSegment('${bmEsc(x.segment)}')" title="${bmEsc(bmScoreNote(x))}"><span class="seg">${bmEsc(x.segment)}</span><span class="bm-score-main"><strong>${x.score==null?'—':x.score}</strong><small>/100</small></span><span class="bm-score-level">${bmEsc(bmScoreLevel(x))}</span><span class="bm-score-meta">${x.match_count||0} ${bmIsAdmin()?'eşleşme':'karşılaştırma'} • Güven ${bmEsc(x.confidence||'DÜŞÜK')}</span>${bmTrendLabel(bmTrendDelta(x.segment,7))}</button>`).join('')}</div>`;
}

function renderTrendChart(points){
  if(!points.length)return '<div class="empty">Henüz tarihçe kaydı yok.</div>';
  const pts=points.slice(-bmTrendDays);
  const w=600,h=128,p=16;
  const x=i=>pts.length===1?w/2:p+(i*(w-2*p)/(pts.length-1));
  const y=score=>h-p-(Number(score)/100)*(h-2*p);
  const line=pts.length>1?pts.map((q,i)=>`${i?'L':'M'} ${x(i).toFixed(1)} ${y(q.score).toFixed(1)}`).join(' '):'';
  const dots=pts.map((q,i)=>`<circle cx="${x(i).toFixed(1)}" cy="${y(q.score).toFixed(1)}" r="3.2"><title>${bmEsc(q.day)} • ${q.score}/100</title></circle>`).join('');
  const grid=[25,50,75].map(v=>`<line x1="${p}" y1="${y(v)}" x2="${w-p}" y2="${y(v)}"/><text x="${p+2}" y="${y(v)-3}">${v}</text>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Rekabet skoru değişimi"><g stroke="currentColor" opacity=".12" stroke-width="1">${grid}</g>${line?`<path d="${line}" fill="none" stroke="var(--navy)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`:''}<g fill="var(--navy)" stroke="var(--surface)" stroke-width="1.5">${dots}</g></svg>`;
}

function renderTrendPanel(){
  const key=bmTrendKey(bmSegment),trend=bmTrendFor(bmSegment);
  const delta=trend?.deltas?.[`${bmTrendDays}d`]??null;
  const pts=trend?.series||[];
  const deltaClass=delta==null?'':delta>0?'up':delta<0?'down':'';
  const deltaText=delta==null?'—':`${delta>0?'+':''}${delta}`;
  const baseline=trend?.baselines?.[`${bmTrendDays}d`];
  const first=bmHistory?.first_recorded_at?new Date(bmHistory.first_recorded_at).toLocaleString('tr-TR',{dateStyle:'short',timeStyle:'short'}):'—';
  const note=delta==null?(bmIsAdmin()?`Baseline ${first} tarihinde başladı; ${bmTrendDays} günlük karşılaştırma için tarihçe birikiyor.`:`${bmTrendDays} günlük değişimi göstermek için geçmiş veri birikiyor.`):`${baseline?.score??'—'}/100 → ${trend?.latest?.score??'—'}/100`;
  return `<div class="bm-trend"><div class="bm-trend-head"><div><b>${bmEsc(key)} • Skor Trendi</b><div class="bm-trend-sub">${bmIsAdmin()?'Saatlik kayıt • her günün son doğrulanmış skoru':'Rekabet skorunun zaman içindeki değişimi'}</div></div><div class="bm-horizons">${[7,30,90].map(d=>`<button class="bm-horizon ${bmTrendDays===d?'active':''}" onclick="setBmTrendDays(${d})">${d} Gün</button>`).join('')}</div></div><div class="bm-trend-body"><div class="bm-chart">${renderTrendChart(pts)}</div><div class="bm-trend-stat"><span>${bmTrendDays} Gün Değişim</span><strong class="${deltaClass}">${deltaText}${delta==null?'':' puan'}</strong><small>${bmEsc(note)}</small></div></div></div>`;
}

function bmCheckedAt(value){
  if(!Number.isFinite(Date.parse(value)))return '';
  return new Date(value).toLocaleString('tr-TR',{timeZone:'Asia/Famagusta',dateStyle:'long',timeStyle:'short'})+' (KKTC)';
}

function bmSourceHealth(s){
  const retained=s.stale&&!s.ok;
  const stamp=bmCheckedAt(s.observed_at);
  const counts=s.ok||retained?`${s.parsed_count||0} ürün • ${s.core_count||0} çekirdek • `:'';
  return `<div class="bm-source"><div class="bm-source-top"><b>${bmEsc(s.name)}</b><span class="status ${s.ok?'ok':'err'}">${s.ok?'SAĞLIKLI':'HATA'}</span></div>
    ${stamp?`<small>${retained?'Son doğrulanmış kayıt':'Kontrol'} • ${bmEsc(stamp)}</small>`:''}
    <small>${counts}${s.response_ms||0} ms</small><small>${bmSourceLink({source_url:s.url})}</small></div>`;
}

function renderBenchmark(d){
  if(!d)return;
  const box=document.getElementById('bmBox'),tabs=document.getElementById('bmTabs');if(!box)return;
  const admin=bmIsAdmin(),sources=d.kktcell_sources||[];
  const failed=sources.filter(s=>!s.ok).length;
  // Only the presentation can fall back. Keep the current source health and
  // the response itself intact for refresh, role changes and segment filters.
  const snapshot=d.last_verified;
  const age=Date.now()-Date.parse(snapshot?.observed_at);
  const historical=failed>0&&age>=-30000&&age<86400000&&snapshot.engine_version===d.engine_version&&
    Array.isArray(snapshot.matches)&&snapshot.matches.length>0;
  if(historical)d={score_methodology:d.score_methodology,history_note:d.history_note,...snapshot};
  const coverage=failed?`<div class="bm-coverage" role="status"><strong>${historical?
    'Son doğrulanmış karşılaştırma • '+bmEsc(bmCheckedAt(snapshot.observed_at)):'Güncel karşılaştırma eksik'}</strong>
    ${failed===sources.length?'Hiçbir KKTCELL kaynağı kontrol edilemedi.':`${sources.length} KKTCELL kaynağından ${failed} tanesi kontrol edilemedi.`}
    ${historical?'Fiyatlar ve skorlar son tam kontrole aittir.':'Yalnızca kontrol edilebilen paketler karşılaştırılabilir.'}</div>`:'';
  const segments=['Tümü',...(d.segments||['Genel','Asker','Öğrenci / Genç','Turist','Premium / Platinum'])];
  tabs.innerHTML=segments.map(s=>`<button class="bm-tab ${bmSegment===s?'active':''}" onclick="setBmSegment('${bmEsc(s)}')">${bmEsc(s)}</button>`).join('');
  const allRows=[...(d.matches||[]),...(d.secondary_matches||[])];const rows=bmSegment==='Tümü'?allRows:allRows.filter(x=>x.segment===bmSegment);
  const countedRows=admin?rows.filter(m=>m.match_status==='Primary'):rows;
  const c=countedRows.reduce((a,m)=>(a[m.position]=(a[m.position]||0)+1,a),{});
  const selectedScore=bmSegment==='Tümü'?d.overall_score:(d.segment_scores||[]).find(x=>x.segment===bmSegment);
  const headers=admin?['Segment','Telsim','KKTCELL','Etiketler','Data T','Data K','Fiyat T','Fiyat K','Data Gap','Fiyat Gap','Değer','Pozisyon']:['Segment','Telsim paketi','KKTCELL paketi','Telsim fiyatı','KKTCELL fiyatı','Avantaj'];
  const notice=bmScoreNote(selectedScore);
  const diagnostics=admin?`<p class="bm-status" data-admin-only>${historical?'Son tam kontroldeki motor':'Canlı motor'} ${bmEsc(d.engine_version)} • ${(d.matches||[]).length} Primary • ${(d.secondary_matches||[]).length} Secondary alternatif • ${d.matching?.effective_counts?.Review||0} inceleme bekliyor • ${d.matching?.effective_counts?.Reject||0} reddedildi</p>`:'';
  const method=admin?`<div class="bm-method" data-admin-only><b>Skor gerekçesi:</b> ${bmEsc(selectedScore?.rationale||'Karşılaştırılabilir veri yok.')}<br><b>Metodoloji:</b> ${bmEsc(d.score_methodology||'')}<br><b>Tarihçe:</b> ${bmEsc(d.history_note||'')} Kaynak sağlığı bozuksa skor tarihçeye yazılmaz.</div>`:'';
  const officialLinks=sources.map(s=>bmSourceLink({source_url:s.url})).filter(Boolean);
  const sourcePanel=admin?`<aside class="bm-panel" data-admin-only><div class="bm-panel-head"><strong>KKTCELL Kaynak Sağlığı</strong><span class="bm-status">Son tarama</span></div><div class="bm-source-list">${sources.map(bmSourceHealth).join('')}</div><div class="bm-actions"><b>Segment:</b> Genel / Asker / Öğrenci-Genç / Turist / Premium-Platinum. <b>MNP, Yeni Hat</b> acquisition etiketi; <b>Ercan, Dijital, Mağaza</b> kanal etiketidir. Faturalı/faturasız, uygunluk ve ürün ailesi eşleşme koşuludur. Avantaj adetleri ve skor yalnız Primary eşleşmeleri kapsar.</div></aside>`:'';
  box.className='';
  if(failed&&!allRows.length){
    box.innerHTML=`${coverage}${renderTrendPanel()}${sourcePanel}`;
    return;
  }
  box.innerHTML=`${coverage}${renderScoreCards(d)}${renderTrendPanel()}${diagnostics}${!admin&&notice?`<p class="bm-status" role="status">${bmEsc(notice)}</p>`:''}
    <div class="bm-kpis"><article class="bm-kpi good"><span>KKTCELL Avantaj</span><strong>${c.KKTCELL_ADVANTAGE||0}</strong></article><article class="bm-kpi bad"><span>Telsim Avantaj</span><strong>${c.TELSIM_ADVANTAGE||0}</strong></article><article class="bm-kpi warn"><span>${admin?'Parite':'Dengeli'}</span><strong>${c.PARITY||0}</strong></article><article class="bm-kpi"><span>${bmEsc(bmSegment)} Skoru</span><strong>${selectedScore?.score==null?'—':selectedScore.score+'/100'}</strong></article></div>
    ${!admin&&rows.some(m=>m.match_status==='Secondary')?'<p class="bm-status">Avantaj sayıları tüm teklifleri kapsar; alternatif teklifler rekabet skoruna dahil edilmez.</p>':''}<div class="bm-grid ${admin?'':'bm-grid-simple'}"><article class="bm-panel"><div class="bm-panel-head"><strong>${bmEsc(bmSegment)} • Ürün ${admin?'Bazlı Karşılaştırma':'karşılaştırma'}${historical?' • '+bmEsc(bmCheckedAt(snapshot.observed_at)):''}</strong><span class="bm-status">${bmEsc(bmScoreLevel(selectedScore))} • Güven ${bmEsc(selectedScore?.confidence||'DÜŞÜK')} • ${rows.length} ${admin?'eşleşme':'karşılaştırma'}${admin?` • ${rows.filter(m=>m.match_status==='Primary').length} Primary`:''}</span></div>${admin?renderSegmentSummary(d.segment_summary||[]):''}<div class="bm-table-wrap"><table class="bm-table ${admin?'':'bm-table-simple'}"><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(renderBenchmarkRow).join(''):`<tr><td colspan="${headers.length}">Bu segmentte karşılaştırılabilir ürün yok.</td></tr>`}</tbody></table></div><div class="bm-mobile">${rows.length?rows.slice(0,40).map(m=>renderBenchmarkCard(m,historical)).join(''):'<div class="empty">Bu segmentte karşılaştırılabilir ürün yok.</div>'}</div>${method}${!admin&&officialLinks.length?`<div class="bm-actions"><b>Kaynaklar:</b> ${sources.map(s=>{const link=bmSourceLink({source_url:s.url});return link?`${bmEsc(s.name)}: ${link}`:''}).filter(Boolean).join(' • ')}</div>`:''}</article>${sourcePanel}</div>`;
}

function renderSegmentSummary(rows){return `<div class="bm-seg-summary">${rows.map(x=>`<div class="bm-seg-mini"><span>${bmEsc(x.segment)}</span><b>${x.score==null?'—':x.score+'/100'}</b><small class="muted">${x.total||0} eşleşme</small></div>`).join('')}</div>`}
function renderBenchmarkRow(m){
  if(!bmIsAdmin())return `<tr><td><b>${bmEsc(m.segment)}</b>${m.match_status==='Secondary'?'<div class="bm-badges">'+bmBadge('Alternatif teklif')+'</div>':''}</td><td><b>${bmEsc(m.telsim.name)}</b><br><small>${bmAllowances(m.telsim)}</small><div class="bm-badges">${bmBadge(m.telsim.acquisition)}${bmBadge(m.telsim.channel)}</div><small>${bmSourceLink(m.telsim)}</small></td><td><b>${bmEsc(m.kktcell.name)}</b><br><small>${bmAllowances(m.kktcell)}</small><div class="bm-badges">${bmBadge(m.kktcell.acquisition)}${bmBadge(m.kktcell.channel)}</div><small>${bmSourceLink(m.kktcell)}</small></td><td>${bmNum(m.telsim.price_try,' TL')}</td><td>${bmNum(m.kktcell.price_try,' TL')}</td><td>${bmPos(m.position)}</td></tr>`;
  const vg=m.gaps?.value_gb_per_100tl;return `<tr><td><b>${bmEsc(m.segment)}</b><div class="bm-badges">${bmBadge(m.match_status)}${bmBadge(m.match_origin==='admin'?'Yönetici kararı':'Otomatik')}</div><small title="${bmEsc((m.reasons||[]).join(' • '))}">Benzerlik ${bmNum(m.match_score)}/100</small></td><td><b>${bmEsc(m.telsim.name)}</b></td><td><b>${bmEsc(m.kktcell.name)}</b></td><td><div class="bm-badges">${bmBadge(m.acquisition)}${bmBadge(m.channel)}${bmBadge(m.kktcell?.acquisition)}${bmBadge(m.kktcell?.channel)}</div></td><td>${bmNum(m.telsim.effective_data_gb,' GB')}</td><td>${bmNum(m.kktcell.effective_data_gb,' GB')}</td><td>${bmNum(m.telsim.price_try,' TL')}</td><td>${bmNum(m.kktcell.price_try,' TL')}</td><td>${bmGap(m.gaps?.data_gb,' GB')}</td><td>${bmGap(m.gaps?.price_try,' TL')}</td><td>${bmGap(vg,' GB/100TL')}</td><td>${bmPos(m.position)}</td></tr>`
}
function renderBenchmarkCard(m,historical=false){
  const admin=bmIsAdmin();
  return `<article class="bm-card"><div class="bm-card-top"><div><h3>${bmEsc(m.segment)}</h3><div class="bm-badges">${!admin&&m.match_status==='Secondary'?bmBadge('Alternatif teklif'):''}${bmBadge(m.acquisition)}${bmBadge(m.channel)}</div>${admin?`<div class="muted">${bmEsc(m.match_status)} • ${bmEsc(m.match_origin==='admin'?'Yönetici kararı':'Otomatik')} • ${bmNum(m.match_score)}/100</div>`:''}</div>${bmPos(m.position)}</div><div class="bm-vs"><div class="bm-side"><span>Telsim</span><b>${bmEsc(m.telsim.name)}</b><small>${admin?bmNum(m.telsim.effective_data_gb,' GB'):bmAllowances(m.telsim)} • ${bmNum(m.telsim.price_try,' TL')}</small>${admin?'':`<br><small>${bmSourceLink(m.telsim)}</small>`}</div><div class="bm-versus">VS</div><div class="bm-side"><span>KKTCELL</span><b>${bmEsc(m.kktcell.name)}</b><small>${admin?bmNum(m.kktcell.effective_data_gb,' GB'):bmAllowances(m.kktcell)} • ${bmNum(m.kktcell.price_try,' TL')}</small><div class="bm-badges">${bmBadge(m.kktcell?.acquisition)}${bmBadge(m.kktcell?.channel)}</div>${admin?'':`<small>${bmSourceLink(m.kktcell)}</small>`}</div></div>${admin&&!historical?`<div class="bm-rec"><b>Öneri:</b> ${bmEsc(m.recommendation)}</div>`:''}</article>`
}

window.MarketPulseAccess?.subscribe?.(()=>{updateBenchmarkHeading();if(bmData)renderBenchmark(bmData)});
window.loadBenchmark=loadBenchmark;window.setBmSegment=setBmSegment;window.setBmTrendDays=setBmTrendDays;
installBenchmark();setInterval(()=>loadBenchmark(false),15*60*1000);
