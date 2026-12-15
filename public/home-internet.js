(()=>{
const state={data:null,view:'tracking',family:'fixed',provider:'Tümü',tech:'Tümü',segment:'all',search:'',bestOnly:true,selected:new Set(),loading:false,days:30,changeProvider:'Tümü',changeType:'all',changeCategory:'all',changeView:'timeline',timelineLimit:40,feedLimit:40,requestId:0,observations:[],socialLoaded:false};
const isAdmin=()=>Boolean(window.MarketPulseAccess?.isAdmin());
const accessReady=()=>Promise.resolve(window.MarketPulseAccess?.ready).catch(()=>null);
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const num=(v,d=0)=>v==null?'—':Number(v).toLocaleString('tr-TR',{maximumFractionDigits:d});
const money=v=>v==null?'—':num(v,2)+' TL';
const dt=v=>v?new Intl.DateTimeFormat('tr-TR',{timeZone:'Asia/Famagusta',dateStyle:'short',timeStyle:'short'}).format(new Date(v)):'—';
function link(url,label){
  try{const u=new URL(url);if(!['https:','http:'].includes(u.protocol))return esc(label);return '<a href="'+esc(u.href)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+' ↗</a>'}catch{return esc(label)}
}
function term(x){return x.duration_days?x.duration_days+' gün'+(x.bonus_days?' + '+x.bonus_days+' gün hediye':''):x.duration_months?x.duration_months+' ay'+(x.bonus_months?' + '+x.bonus_months+' ay hediye':''):'Süre yayımlanmıyor'}
const prepaid=x=>x.price_status==='prepaid'&&x.total_price_try>0;
const totalPrice=x=>money(x.total_price_try)+(prepaid(x)?' peşin':'');
const price=x=>x.effective_monthly_try!=null?money(x.effective_monthly_try):prepaid(x)?'—':x.price_status==='quote'?'Teklif ile':'Fiyat yayımlanmıyor';
const statusText={shared:'Ortak katalog',archived:'Arşiv kaynak',tracked:'İzleniyor',partial:'Kısmi kapsam',stale:'Son doğrulanmış veri',website_unverified:'Site doğrulanamadı',unavailable:'Erişim / ayrıştırma sorunu',discovery:'Paket doğrulaması gerekli',source_needed:'Kaynak gerekli',pending:'İlk tarama bekleniyor',ok:'Sağlıklı',error:'Erişim sorunu',parse_error:'Paket okunamadı'};
// Stable categories describe the recorded field, independently of source severity.
const changeCategories=[
  {id:'all',label:'Tüm kategoriler',icon:'◫'},
  {id:'new',label:'Yeni paket',icon:'+'},
  {id:'price',label:'Fiyat',icon:'₺'},
  {id:'speed',label:'Hız',icon:'↗'},
  {id:'quota',label:'Kota',icon:'∞'},
  {id:'term',label:'Süre / Taahhüt',icon:'◷'},
  {id:'campaign',label:'Kampanya / Hediye',icon:'✦'},
  {id:'technology',label:'Teknoloji',icon:'◇'},
  {id:'removed',label:'Kaldırılan',icon:'−'},
  {id:'other',label:'Diğer koşullar',icon:'…'}
];
const changeFields=[
  ['speed_down_mbps','Download Hızı','speed'],['speed_up_mbps','Upload Hızı','speed'],
  ['effective_monthly_try','Efektif Aylık Ücret','price'],['price_monthly_try','Aylık Ücret','price'],['total_price_try','Toplam Ücret','price'],['install_fee_try','Kurulum Ücreti','price'],['price_status','Fiyat Durumu','price'],
  ['duration_months','Taahhüt / Ödeme Süresi','term'],['duration_days','Ödeme Süresi (gün)','term'],
  ['bonus_months','Hediye Ay','campaign'],['bonus_days','Hediye Gün','campaign'],
  ['unlimited','Limitsiz','quota'],['data_limit_gb','Kota','quota'],['technology','Teknoloji','technology'],
  ['availability','Kampanya durumu','campaign'],['expires_at','Kampanya bitişi','campaign'],['campaign_text','Kampanya koşulları','campaign']
];
function recordedField(c){return changeFields.find(([key])=>key===c.field_key)||changeFields.find(([key,label])=>label===c.field_name||key===c.field_name)||(['Fiyat','price_try'].includes(c.field_name)?['price_try','Fiyat','price']:null)}
function changeCategory(c){
  if(c.change_type==='removed')return 'removed';
  if(c.change_type==='added')return c.product_key?.includes('|campaign|')?'campaign':'new';
  return recordedField(c)?.[2]||'other';
}
function categoryDetails(id){return changeCategories.find(c=>c.id===id)||changeCategories.at(-1)}
function categoryIcon(category){return '<span class="hi-category-icon" aria-hidden="true">'+category.icon+'</span>'}
function categoryBadge(c){const category=categoryDetails(changeCategory(c));return '<span class="hi-category-badge hi-cat-'+category.id+'">'+categoryIcon(category)+'<span>'+category.label+'</span></span>'}
function knownNumber(value){
  if(typeof value==='number')return Number.isFinite(value)?value:null;
  if(typeof value!=='string'||!value.trim()||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))return null;
  const parsed=Number(value);return Number.isFinite(parsed)?parsed:null;
}
function changeDirection(c){
  if(changeKind(c)!=='field_changed')return '';
  const field=recordedField(c);if(!field)return '';
  const [key,,category]=field;
  if(key==='unlimited'){
    const before=String(c.old_value),after=String(c.new_value);
    return before==='false'&&after==='true'?'Limitsize geçti':before==='true'&&after==='false'?'Kotalı pakete geçti':'';
  }
  const before=knownNumber(c.old_value),after=knownNumber(c.new_value);
  if(before==null||after==null||before===after)return '';
  const up=after>before,delta=num(Math.abs(after-before),2),arrow=up?'↑':'↓';
  if(category==='price'&&key!=='price_status')return arrow+' Fiyat '+(up?'arttı':'düştü')+' · '+delta+' TL';
  if(category==='speed')return arrow+' Hız '+(up?'arttı':'düştü')+' · '+delta+' Mbps';
  if(key==='data_limit_gb')return arrow+' Kota '+(up?'arttı':'azaldı')+' · '+delta+' GB';
  if(category==='term'||key==='bonus_months'||key==='bonus_days')return arrow+' '+(key.startsWith('bonus_')?'Hediye süre':'Süre')+' '+(up?'uzadı':'kısaldı')+' · '+delta+(key.endsWith('_days')?' gün':' ay');
  return '';
}
function renderCategoryFilters(rows){
  const counts=new Map();for(const row of rows){const key=changeCategory(row);counts.set(key,(counts.get(key)||0)+1)}
  const focused=$('hiChangeCategories').contains(document.activeElement)?document.activeElement.dataset.hiCategory:null;
  $('hiChangeCategories').innerHTML=changeCategories.filter(c=>c.id==='all'||counts.has(c.id)||c.id===state.changeCategory).map(c=>{
    const count=c.id==='all'?rows.length:counts.get(c.id)||0;
    return '<button class="hi-category-chip hi-cat-'+c.id+'" data-hi-category="'+c.id+'" aria-pressed="'+(state.changeCategory===c.id)+'" aria-label="'+c.label+': '+count+' değişiklik">'+categoryIcon(c)+'<span>'+c.label+'</span><span class="hi-category-count">'+count+'</span></button>';
  }).join('');
  if(focused&&changeCategories.some(c=>c.id===focused))$('hiChangeCategories').querySelector('[data-hi-category="'+focused+'"]')?.focus({preventScroll:true});
}
function ensure(){
  const shell=document.querySelector('main.shell');if(!shell||$('home-internet-section'))return;
  const admin=isAdmin();
  const section=document.createElement('section');section.id='home-internet-section';section.className='section hi-section';
  section.innerHTML=[
    '<div class="section-title hi-title"><div><h2>Ev İnterneti</h2><p>Paketleri, fiyatları ve kampanyaları karşılaştırın.</p></div><div class="hi-actions"><span id="hiUpdated" class="view-chip">Veri bekleniyor</span><button class="btn" id="hiScanBtn">'+(admin?'Şimdi Tara':'Yenile')+'</button></div></div>',
    '<nav class="hi-subnav" aria-label="Ev İnterneti görünümleri"><button data-view="tracking" aria-pressed="true">Rakip Takip</button><button data-view="compare" aria-pressed="false">Ürün Karşılaştırma <span id="hiSelectedCount"></span></button><button data-view="social" aria-pressed="false">Reklam &amp; Sayfalar</button></nav>',
    '<p id="hiMessage" role="status" aria-live="polite"></p><p id="hiFreshness" class="hi-help"></p>',
    '<div id="hiMarketViews">',
      '<div class="hi-family-tabs" aria-label="İnternet türü"><button class="hi-family-tab" data-family="fixed">Sabit İnternet</button><button class="hi-family-tab" data-family="fwa">Superbox / Red Box</button></div>',
      '<div id="hiTrackingTop">',
        '<div class="hi-changes-heading"><div><h3>Değişiklikler</h3><p>Yeni paketleri, fiyat hareketlerini ve değişen koşulları takip edin.</p></div><div class="tabs" aria-label="Ev interneti değişiklik dönemi">'+[7,30,90].map(days=>'<button class="tab" data-hi-days="'+days+'" aria-pressed="'+(days===30)+'">'+days+' gün</button>').join('')+'</div></div>',
        '<div class="hi-change-filters"><div class="hi-filter"><label for="hiChangeProvider">Sağlayıcı</label><select id="hiChangeProvider"><option>Tümü</option></select></div><div class="hi-filter"><label for="hiChangeType">Değişiklik türü</label><select id="hiChangeType"><option value="all">Tüm değişiklikler</option><option value="added">Yeni paket / kampanya</option><option value="field_changed">Fiyat ve koşul değişiklikleri</option><option value="removed">Kaldırılan paket / kampanya</option></select></div></div>',
        '<div id="hiChangeCategories" class="hi-category-filters" role="group" aria-label="Değişiklik kategorileri"></div>',
        '<p id="hiChangeStatus" class="hi-help" role="status" aria-live="polite">Değişiklikler yükleniyor…</p>',
        (!admin?'<div class="tabs hi-change-views" aria-label="Değişiklik görünümü"><button class="tab active" data-hi-change-view="timeline" aria-pressed="true">Zaman Çizelgesi</button><button class="tab" data-hi-change-view="feed" aria-pressed="false">Değişiklik Akışı</button></div>':''),
        '<div class="hi-change-grid '+(admin?'':'hi-change-single')+'"><article id="hiTimelinePanel" class="hi-panel"><div class="panel-head"><strong>Zaman Çizelgesi</strong><span>En yeni önce</span></div><div id="hiChanges" class="timeline"><div class="empty">Değişiklikler yükleniyor…</div></div><div class="market-list-footer"><span id="hiTimelineCount"></span><button class="btn" id="hiTimelineMore" data-hi-more="timeline" hidden>Daha fazla göster</button></div></article>',
        '<article id="hiFeedPanel" class="hi-panel"'+(admin?'':' hidden')+'><div class="panel-head"><strong>Değişiklik Akışı</strong><span>Önce / Sonra</span></div><div id="hiChangeFeed" class="change-feed"><div class="empty">Değişiklikler yükleniyor…</div></div><div class="market-list-footer"><span id="hiFeedCount"></span><button class="btn" id="hiFeedMore" data-hi-more="feed" hidden>Daha fazla göster</button></div></article></div>',
      '</div>',
      '<div id="hiKpis" class="hi-kpis"></div>',
      '<div id="hiCompareView" hidden><article class="hi-panel"><div class="panel-head"><strong>Seçili ürünleri karşılaştır</strong><button class="btn" data-clear-selection>Seçimi temizle</button></div><div id="hiCompareResult"></div></article></div>',
      '<div class="hi-toolbar hi-catalog-toolbar">',
        '<div class="hi-filter"><label for="hiProvider">Sağlayıcı</label><select id="hiProvider"><option>Tümü</option></select></div>',
        '<div class="hi-filter"><label for="hiTech">Teknoloji</label><select id="hiTech"><option>Tümü</option></select></div>',
        '<div class="hi-filter"><label for="hiSegment">Hizmet türü</label><select id="hiSegment"><option value="all">Tüm hizmetler</option value="residential">Bireysel</option><option value="business">Kurumsal</option></select></div>',
        '<div class="hi-filter"><label for="hiSearch">Paket ara</label><input id="hiSearch" type="search" placeholder="Paket adı veya hız"></div>',
        '<label class="hi-toggle"><input id="hiBestOnly" type="checkbox" checked>Her paketin en uygun dönemi</label>',
      '</div>',
      '<article class="hi-panel"><div class="panel-head"><strong>Paketler ve hizmetler</strong><span id="hiRowCount"></span></div><p class="hi-help">Karşılaştırmak için 2–4 teklif seçin. Efektif aylık tutar hediye süreyi içerir; kurulum, kablo ve modem ayrıca değerlendirilir.</p><div class="table-wrap"><table class="data-table hi-table"><thead><tr><th>Seç</th><th>Sağlayıcı / Ürün</th><th>Teknoloji</th><th>İndirme / Yükleme</th><th>Ödeme + Hediye</th><th>Toplam Paket</th><th>Efektif Aylık</th><th>Kurulum</th><th>Doğrulama</th></tr></thead><tbody id="hiProducts"><tr><td colspan="9">Yükleniyor…</td></tr></tbody></table></div></article>',
      '<div id="hiTrackingBottom"><article class="hi-panel" id="hiCampaignPanel"><div class="panel-head"><strong>Kampanyalar</strong><span id="hiCampaignCount"></span></div><p class="hi-help">Süresi dolmuş kampanyalar paket fiyatlarına dahil edilmez.</p><div id="hiCampaigns"></div></article><article class="hi-panel" data-admin-only><div class="panel-head"><strong>BTHK şirket kapsamı</strong><span id="hiCoverageCount"></span></div><p class="hi-help" id="hiScopeNote"></p><div class="table-wrap"><table class="data-table hi-directory"><thead><tr><th>Şirket / Markalar</th><th>Web sitesi ve paketler</th><th>Kapsam</th><th>Teklif</th></tr></thead><tbody id="hiCompanies"></tbody></table></div></article>',
      '<article class="hi-panel" data-admin-only><div class="panel-head"><strong>Kaynak Sağlığı ve İzlenen Kaynaklar</strong><span id="hiSourceCount"></span></div><div id="hiSources" class="hi-source-list"></div></article></div>',
    '</div>',
    '<div id="hiSocialView" hidden><div id="hiAdVisualMount"></div>',
      '<article class="hi-panel hi-social-intro"><h3>Reklamlar ve sosyal hesaplar</h3>'+(admin?'<p>Resmî hesapları açın, gördüğünüz reklamı veya paylaşımı bağlantısı ve notuyla kaydedin. Gözlemler ekip içinde saklanır.</p><p><b>Reklam görselleri ayrı analiz ediliyor.</b> Ev İnterneti sonuçları aşağıda; GSM ve MNP için <a href="#ads">Reklam Analizi</a> ekranını açın. Sosyal sayfa notları manuel kaydedilir. Sayfa kimliği doğrulanmayan markalarda Ad Library bağlantısı marka araması açar; sonuçların markaya ait olduğunu kontrol edin.</p><label for="hiAdCountry">Ad Library ülke filtresi </label><select id="hiAdCountry"><option value="ALL">Tüm ülkeler</option><option value="CY">Kıbrıs (CY)</option><option value="TR">Türkiye (TR)</option></select><small>Ülke filtresi reklamın erişimini sınırlar; KKTC kapsamının tamamını garanti etmez.</small>':'<p>Markaların reklamlarına ve sosyal hesaplarına ulaşın. Diğer kategoriler için <a href="#ads">tüm reklamları açın</a>.</p>')+'</article>',
      '<div id="hiSocialCards" class="hi-social-grid"></div>',
      '<article class="hi-panel hi-observation" data-admin-only><h3>Gözlem kaydet</h3><form id="hiObservationForm"><div class="hi-observation-grid"><label>Marka<select id="hiObservationBrand" required></select></label><label>Tür<select id="hiObservationKind"><option value="ad">Reklam</option><option value="post">Paylaşım</option><option value="page">Sayfa</option></select></label></div><label>Kaynak bağlantısı<input id="hiObservationUrl" type="url" required placeholder="https://www.facebook.com/…" maxlength="2048"></label><label>Gözlem notu<textarea id="hiObservationNote" required minlength="3" maxlength="2000" placeholder="Kampanya, fiyat, hedef kitle veya gördüğünüz değişiklik"></textarea></label><button class="btn" id="hiSaveObservation" type="submit">Gözlemi kaydet</button><span id="hiObservationStatus" role="status"></span></form></article>',
      '<article class="hi-panel" data-admin-only><div class="panel-head"><strong>Gözlem geçmişi</strong><span>Manuel inceleme kayıtları</span></div><div id="hiObservations"></div></article>',
    '</div>'
  ].join('');
  if(!admin)section.querySelectorAll('[data-admin-only]').forEach(el=>el.remove());
  shell.append(section);
  $('hiScanBtn').addEventListener('click',()=>load(isAdmin()));
  section.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.view)setView(b.dataset.view);
    if(b.dataset.family)setFamily(b.dataset.family);
    if(b.dataset.hiDays)selectDays(Number(b.dataset.hiDays));
    if(b.dataset.hiMore){if(b.dataset.hiMore==='timeline')state.timelineLimit+=40;else state.feedLimit+=40;renderChanges()}
    if(b.dataset.hiCategory&&changeCategories.some(c=>c.id===b.dataset.hiCategory)){state.changeCategory=b.dataset.hiCategory;resetChangeLimits();renderChanges()}
    if(b.dataset.hiChangeView){state.changeView=b.dataset.hiChangeView;renderChanges()}
    if(b.hasAttribute('data-clear-selection')){state.selected.clear();renderProducts();renderCompare()}
    if(b.dataset.observe&&isAdmin()){$('hiObservationBrand').value=b.dataset.observe;$('hiObservationUrl').value=b.dataset.url||'';$('hiObservationNote').focus()}
  });
  section.addEventListener('change',e=>{if(e.target.dataset.pick)pick(e.target.dataset.pick,e.target.checked)});
  for(const [id,key] of [['hiProvider','provider'],['hiTech','tech'],['hiSegment','segment']])$(id).addEventListener('change',e=>{state[key]=e.target.value;renderProducts()});
  for(const [id,key] of [['hiChangeProvider','changeProvider'],['hiChangeType','changeType']])$(id).addEventListener('change',e=>{state[key]=e.target.value;resetChangeLimits();renderChanges()});
  $('hiSearch').addEventListener('input',e=>{state.search=e.target.value;renderProducts()});
  $('hiBestOnly').addEventListener('change',e=>{state.bestOnly=e.target.checked;renderProducts()});
  $('hiAdCountry')?.addEventListener('change',renderSocial);
  $('hiObservationForm')?.addEventListener('submit',saveObservation);
}
function bestRows(rows){
  if(!state.bestOnly)return rows;
  const map=new Map();
  for(const r of rows){
    const k=[r.provider,r.name,r.technology,r.speed_down_mbps,r.speed_up_mbps,r.market_segment].join('|'),old=map.get(k);
    if(!old||old.stale&&!r.stale||old.stale===r.stale&&(r.effective_monthly_try??Infinity)<(old.effective_monthly_try??Infinity))map.set(k,r);
  }
  // Selected contract variants stay visible while comparing.
  const keys=new Set([...map.values()].map(x=>x.product_key));
  return [...map.values(),...rows.filter(x=>state.selected.has(x.product_key)&&!keys.has(x.product_key))];
}
function filtered(){
  let rows=(state.data?.products||[]).filter(x=>(x.product_family||'fixed')===state.family);
  if(state.provider!=='Tümü')rows=rows.filter(x=>x.provider===state.provider);
  if(state.tech!=='Tümü')rows=rows.filter(x=>x.technology===state.tech);
  if(state.segment!=='all')rows=rows.filter(x=>(x.market_segment||'residential')===state.segment);
  const query=state.search.toLocaleLowerCase('tr');if(query)rows=rows.filter(x=>[x.name,x.provider,x.speed_down_mbps].join(' ').toLocaleLowerCase('tr').includes(query));
  return bestRows(rows).sort((a,b)=>Number(a.stale)-Number(b.stale)||(a.effective_monthly_try??Infinity)-(b.effective_monthly_try??Infinity)||a.provider.localeCompare(b.provider,'tr'));
}
function renderProducts(){
  const rows=filtered();$('hiRowCount').textContent=rows.length+' teklif';
  $('hiProducts').innerHTML=rows.map(x=>'<tr class="'+(x.stale?'hi-stale':'')+'"><td><input type="checkbox" data-pick="'+esc(x.product_key)+'" '+(state.selected.has(x.product_key)?'checked':'')+' aria-label="'+esc(x.provider+' '+x.name+' '+term(x)+' karşılaştır')+'"></td><td><b>'+esc(x.provider)+'</b><div>'+link(x.product_url||x.source_url,x.name)+'</div><small>'+esc(x.market_segment==='business'?'Kurumsal':'Bireysel')+'</small></td><td>'+esc(x.technology)+'</td><td>'+num(x.speed_down_mbps)+' / '+num(x.speed_up_mbps)+' Mbps</td><td>'+esc(term(x))+'</td><td>'+totalPrice(x)+'</td><td><b>'+esc(price(x))+'</b></td><td>'+money(x.install_fee_try)+'</td><td><span class="status '+(x.stale?'warn':'ok')+'">'+(x.stale?'Son doğrulanmış':'Doğrulandı')+'</span><small>'+dt(x.verified_at)+'</small></td></tr>').join('')||'<tr><td colspan="9" class="empty">Bu seçimde henüz yayımlanmış paket yok.</td></tr>';
}
function pick(key,checked){
  $('hiMessage').textContent='';
  if(checked){
    if(state.selected.size>=4){$('hiMessage').textContent='Aynı anda en fazla 4 teklif karşılaştırabilirsiniz.';renderProducts();return}
    const rows=(state.data?.products||[]),candidate=rows.find(x=>x.product_key===key),existing=rows.find(x=>state.selected.has(x.product_key));
    if(existing&&candidate&&(existing.product_family||'fixed')!==(candidate.product_family||'fixed')){$('hiMessage').textContent='Sabit internet ve FWA tekliflerini ayrı karşılaştırın. Önce mevcut seçimi temizleyin.';renderProducts();return}
    state.selected.add(key);
  }else state.selected.delete(key);
  renderCompare();
}
function renderCompare(){
  $('hiSelectedCount').textContent=state.selected.size?'('+state.selected.size+')':'';
  const rows=(state.data?.products||[]).filter(x=>state.selected.has(x.product_key));
  if(rows.length<2){$('hiCompareResult').innerHTML='<p class="hi-help">Yan yana görmek için aşağıdaki paketlerden 2–4 teklif seçin.</p>';return}
  const fields=[
    ['Teknoloji',x=>esc(x.technology)],['Hizmet türü',x=>x.market_segment==='business'?'Kurumsal':'Bireysel'],
    ['İndirme',x=>num(x.speed_down_mbps)+' Mbps'],['Yükleme',x=>num(x.speed_up_mbps)+' Mbps'],
    ['Kota',x=>x.unlimited===true?'Limitsiz':x.data_limit_gb?num(x.data_limit_gb)+' GB':'Kaynakta belirtilmiyor'],
    ['Ödeme ve hediye süre',x=>esc(term(x))],['Toplam paket',totalPrice],
    ['Efektif aylık',x=>'<b>'+esc(price(x))+'</b>'],['Kurulum',x=>money(x.install_fee_try)],
    ['12 ay eşdeğer',x=>money(x.first_year_equiv_try)],['Mbps / 100 TL',x=>num(x.mbps_per_100tl,2)],
    ['Koşullar',x=>esc((x.features||[]).join(' • ')||'Kaynağı kontrol edin')],
    ['Son doğrulama',x=>(x.stale?'Güncellik doğrulanamadı • ':'')+dt(x.verified_at)],
    ['Kaynak',x=>link(x.source_url,'Paket sayfası')]
  ];
  const mixed=new Set(rows.map(x=>[x.technology,x.market_segment,term(x),x.unlimited,x.data_limit_gb,x.speed_down_mbps,x.speed_up_mbps].join('|'))).size>1;
  $('hiCompareResult').innerHTML=(mixed?'<p class="hi-help hi-warning">Teknoloji, süre, kota veya hizmet türü farklı. Bu tablo koşulları yan yana gösterir; otomatik eşdeğerlik sonucu değildir.</p>':'')+
    '<div class="table-wrap"><table class="data-table hi-comparison"><thead><tr><th>Özellik</th>'+rows.map(x=>'<th>'+esc(x.provider)+'<br>'+esc(x.name)+'</th>').join('')+'</tr></thead><tbody>'+
    fields.map(([label,render])=>'<tr><th scope="row">'+esc(label)+'</th>'+rows.map(x=>'<td>'+render(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div><p class="hi-help">12 ay eşdeğer toplamı bir yıllık satış teklifi değildir. Gün bazlı paketler için 30 gün bir ay kabul edilir. Fiyatı belirtilmeyen hizmetlere sıfır fiyat atanmaz.</p>';
}
function renderKpis(){
  const d=state.data,rows=d.products.filter(x=>(x.product_family||'fixed')===state.family),current=rows.filter(x=>!x.stale);
  const end=new Date(d.window_end||d.generated_at||Date.now()).getTime(),changes7d=familyChanges().filter(c=>new Date(c.detected_at).getTime()>=end-7*86400000&&new Date(c.detected_at).getTime()<end).length;
  const priced=current.filter(x=>x.effective_monthly_try>0||prepaid(x)).length;
  const cards=isAdmin()?[['BTHK şirket kapsamı',d.companies?.length||0,'29 şirket • 2026 Q2 listesi'],['Paket verisi alınan şirket',d.metrics.tracked_companies||0,'Kaynak durumu aşağıda'],['Güncel teklif',current.length,priced+' fiyatlı • '+rows.filter(x=>x.stale).length+' eski kayıt'],['7 günlük değişiklik',changes7d,'Fiyat, hız ve süre takibi']]:[['Sağlayıcı',new Set(rows.map(x=>x.provider)).size,'Paketleri karşılaştırın'],['Güncel teklif',current.length,'Son doğrulanan paketler'],['Fiyatı yayımlanan',priced,current.some(prepaid)?'Aylık veya peşin tutar':'Aylık tutarı karşılaştırın'],['7 günlük değişiklik',changes7d,'Fiyat, hız ve süre']];
  $('hiKpis').innerHTML=cards.map(([label,value,note])=>'<article class="hi-kpi"><span>'+esc(label)+'</span><strong>'+num(value)+'</strong><small>'+esc(note)+'</small></article>').join('');
}
function changeFamily(c){
  if(c.product_family)return c.product_family;
  const source=(state.data?.sources||[]).find(s=>s.slug===c.source_slug);
  return source?.product_family||(/superbox|redbox/.test(c.source_slug||'')?'fwa':'fixed');
}
function familyChanges(){return (state.data?.changes||[]).filter(c=>changeFamily(c)===state.family)}
function resetChangeLimits(){state.timelineLimit=40;state.feedLimit=40}
function changeKind(c){return ['added','removed'].includes(c.change_type)?c.change_type:'field_changed'}
function changeLabel(c){
  const campaign=c.product_key?.includes('|campaign|');
  return c.change_type==='added'?(campaign?'Yeni kampanya':'Yeni paket'):c.change_type==='removed'?(campaign?'Kampanya kaldırıldı':'Paket kaldırıldı'):'Koşul değişikliği';
}
function changeValue(v,field){
  if(v==null||v==='')return '—';
  if(field==='Limitsiz')return String(v)==='true'?'Limitsiz':String(v)==='false'?'Kotalı':String(v);
  if(field==='Fiyat Durumu')return ({quote:'Teklif ile',published:'Yayımlanıyor',prepaid:'Peşin',unpublished:'Yayımlanmıyor',unknown:'Belirtilmiyor'})[v]||String(v);
  if(field==='Kampanya durumu')return ({active:'Aktif',expired:'Süresi doldu',unconfirmed:'Geçerlilik teyidi gerekli'})[v]||String(v);
  const n=knownNumber(v);
  if(n!==null){
    if(/Ücret|Fiyat|price|fee/.test(field||''))return money(n);
    if(/Hızı|mbps/.test(field||''))return num(n,2)+' Mbps';
    if(field==='Kota')return num(n,2)+' GB';
    if(/Gün|gün/.test(field||''))return num(n)+' gün';
    if(/Ay|Süresi/.test(field||''))return num(n)+' ay';
    return num(n,2);
  }
  try{const p=JSON.parse(v);if(p&&typeof p==='object')return p.name||'Paket kaydı'}catch{}
  return String(v);
}
function changeField(c){return ({'Download Hızı':'İndirme hızı','Upload Hızı':'Yükleme hızı'})[c.field_name]||c.field_name||'Koşul'}
function offerSummary(c){
  try{
    const p=JSON.parse(c.change_type==='removed'?c.old_value:c.new_value);
    if(!p||typeof p!=='object')return '';
    return [p.technology,p.speed_down_mbps!=null?num(p.speed_down_mbps)+' Mbps':null,p.effective_monthly_try!=null?money(p.effective_monthly_try)+'/ay':prepaid(p)?totalPrice(p):null,p.duration_months||p.duration_days?term(p):null].filter(Boolean).join(' • ');
  }catch{return ''}
}
function changeMarkup(c,detail=false){
  if(changeKind(c)!=='field_changed')return '<span>'+esc(changeLabel(c))+'</span>'+(offerSummary(c)?'<div class="muted">'+esc(offerSummary(c))+'</div>':'');
  const before=esc(changeValue(c.old_value,c.field_name)),after=esc(changeValue(c.new_value,c.field_name));
  return detail?'<div class="hi-diff-label">'+esc(changeField(c))+'</div><div class="hi-diff-values"><div><small>Önce</small><span>'+before+'</span></div><span aria-hidden="true">→</span><div><small>Sonra</small><strong>'+after+'</strong></div></div>':'<span>'+esc(changeField(c))+': '+before+' → '+after+'</span>';
}
function renderChanges(){
  $('hiTimelinePanel').hidden=!isAdmin()&&state.changeView!=='timeline';$('hiFeedPanel').hidden=!isAdmin()&&state.changeView!=='feed';
  $('home-internet-section').querySelectorAll('[data-hi-change-view]').forEach(b=>{const active=b.dataset.hiChangeView===state.changeView;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))});
  if(!state.data)return;
  const all=familyChanges().sort((a,b)=>new Date(b.detected_at)-new Date(a.detected_at)||Number(b.id||0)-Number(a.id||0));
  const providers=[...new Set(all.map(c=>c.provider).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'tr'));
  if(state.changeProvider!=='Tümü'&&!providers.includes(state.changeProvider))providers.push(state.changeProvider);
  $('hiChangeProvider').innerHTML='<option>Tümü</option>'+providers.map(p=>'<option>'+esc(p)+'</option>').join('');$('hiChangeProvider').value=state.changeProvider;
  const scoped=all.filter(c=>(state.changeProvider==='Tümü'||c.provider===state.changeProvider)&&(state.changeType==='all'||changeKind(c)===state.changeType));
  renderCategoryFilters(scoped);
  const rows=scoped.filter(c=>state.changeCategory==='all'||changeCategory(c)===state.changeCategory);
  const empty='<div class="empty">'+(all.length?'Bu filtrelere uygun değişiklik yok.':'Seçili dönemde kaydedilmiş değişiklik yok.')+'</div>';
  const timeline=rows.slice(0,state.timelineLimit),feed=rows.slice(0,state.feedLimit);
  const severity=c=>['critical','high','medium','low'].includes(c.severity)?c.severity:'medium';
  $('hiChanges').innerHTML=rows.length?timeline.map(c=>'<div class="tl '+severity(c)+' hi-cat-'+changeCategory(c)+'" data-change-category="'+changeCategory(c)+'" data-change-id="'+esc(c.id)+'"><div class="tl-time">'+dt(c.detected_at)+'</div><div class="tl-axis"><span class="tl-dot"></span></div><div class="tl-content">'+categoryBadge(c)+'<b>'+esc(c.product_name||'Paket')+'</b><div class="hi-change-provider">'+esc(c.provider)+'</div><div class="muted">'+changeMarkup(c)+'</div></div></div>').join(''):empty;
  $('hiChangeFeed').innerHTML=rows.length?feed.map(c=>'<article class="change hi-cat-'+changeCategory(c)+'" data-change-category="'+changeCategory(c)+'" data-change-id="'+esc(c.id)+'"><div class="change-top"><div><div class="change-title">'+esc(c.product_name||'Paket')+'</div><div class="change-meta">'+esc(c.provider)+' • '+dt(c.detected_at)+'</div></div>'+categoryBadge(c)+'</div><div class="diff">'+(changeDirection(c)?'<div class="hi-change-direction">'+esc(changeDirection(c))+'</div>':'')+changeMarkup(c,true)+'</div>'+(c.source_url?'<div class="hi-change-source">'+link(c.source_url,c.source_name||'Paket kaynağı')+'</div>':'')+'</article>').join(''):empty;
  for(const [prefix,shown] of [['hiTimeline',timeline],['hiFeed',feed]]){$(prefix+'Count').textContent=shown.length+' / '+rows.length+' değişiklik';$(prefix+'More').hidden=shown.length>=rows.length}
  const days=state.data.window_days||state.data.days||30;
  $('hiChangeStatus').textContent=(state.family==='fwa'?'Superbox / Red Box':'Sabit İnternet')+' • Son '+days+' gün • '+rows.length+' değişiklik'+(state.changeCategory==='all'?'':' • '+categoryDetails(state.changeCategory).label)+(isAdmin()?' • İlk başarılı tarama başlangıç kaydıdır.':'');
  $('home-internet-section').querySelectorAll('[data-hi-days]').forEach(b=>{const active=Number(b.dataset.hiDays)===state.days;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))});
}
async function selectDays(days){if(state.scanning||![7,30,90].includes(days)||days===state.days)return;state.days=days;resetChangeLimits();return load()}
const isArchived=s=>s.retired||s.status==='archived';
const isMonitored=s=>!isArchived(s)&&!s.catalog_source&&s.status!=='shared';
function pageStatus(s,url,role){
  const pages=s.meta?.pages;
  const page=Array.isArray(pages)?pages.find(p=>p?.url===url&&(!role||p.role===role)):null;
  const info=role==='info';
  let status='Kontrol bekleniyor';
  if(page?.ok===true)status=info?'Erişilebilir':page.linked&&!page.count?'Detay bağlantısı doğrulandı':'Doğrulandı'+(Number.isInteger(page.count)?' · '+num(page.count)+' teklif':'');
  if(page?.ok===false)status=(info?'Erişilemedi':'Doğrulanamadı')+(Number.isInteger(page.http_status)&&page.http_status>=400?' (HTTP '+page.http_status+')':'');
  return status+(info&&page?.transport==='local-chrome'?' · Yerel Chrome':'');
}
function detailLink(s){
  if(s.info_url)return '<small>5G Evinde paket detayı · '+pageStatus(s,s.url,'pricing')+'</small>'+
    '<small>'+link(s.info_url,'Tanıtım sayfası')+' · '+pageStatus(s,s.info_url,'info')+'</small>';
  if(!s.detail_url)return '';
  return '<small>Tanıtım sayfası · '+pageStatus(s,s.url)+'</small>'+
    '<small>'+link(s.detail_url,'5G Evinde paket detayı')+' · '+pageStatus(s,s.detail_url)+'</small>';
}
function crossCheck(s){
  if(!['kktcell-superbox','lifecell-digital-superbox'].includes(s.slug))return '';
  switch(s.meta?.cross_check){
    case 'matched':return '<small>5G Evinde fiyatları iki kaynakta da aynı.</small>';
    case 'conflict':return '<small class="hi-source-error">5G Evinde fiyatları iki kaynakta farklı.</small>';
    case 'unavailable':return '<small>5G Evinde fiyatları karşılaştırılamadı.</small>';
    default:return '';
  }
}
function sourceRow(s){
  const count=s.status!=='ok'?'Sayı doğrulanamadı':s.kind==='campaigns'?num(s.campaign_count||0)+' kampanya':num(s.parsed_count)+' teklif';
  return '<div class="hi-source"><div><b>'+link(s.url,s.name)+'</b><small>'+esc(s.ownership_group||'')+'</small>'+
    (s.coverage_note?'<small>'+esc(s.coverage_note)+'</small>':'')+detailLink(s)+crossCheck(s)+
    (s.error?'<small class="hi-source-error">'+esc(s.error)+'</small>':'')+
    '</div><div class="hi-source-meta"><span class="status '+(s.status==='ok'?'ok':'warn')+'">'+esc(statusText[s.status]||s.status)+'</span>'+
    (s.meta?.transport==='local-chrome'?'<small>Yerel Chrome</small>':'')+
    '<small>'+count+(s.retained_count?' • '+num(s.retained_count)+' eski kayıt korunuyor':'')+'</small><small>'+dt(s.captured_at)+'</small></div></div>';
}
function renderCoverage(monitored){
  if(!isAdmin()||!$('hiCompanies'))return;
  const companies=state.data.companies||[];$('hiCoverageCount').textContent=companies.length+' şirket';
  $('hiScopeNote').innerHTML=esc(state.data.scope?.note||'')+' '+link(state.data.scope?.report_url,'BTHK raporu')+' • '+link(state.data.scope?.directory_url,'Resmî firma rehberi');
  $('hiCompanies').innerHTML=companies.map(c=>'<tr><td><b>'+esc(c.legal_name)+'</b><small>'+esc(c.brands.join(' • '))+'</small></td><td>'+ (c.website?link(c.website,'Web sitesi'):'Site doğrulanamadı')+'<div class="hi-source-links">'+c.sources.filter(s=>!isArchived(s)).map(s=>link(s.url,s.name)).join('<br>')+'</div></td><td><span class="status '+(['tracked','partial'].includes(c.status)?'ok':'warn')+'">'+esc(statusText[c.status]||c.status)+'</span></td><td>'+num(c.current_products)+' güncel<br><small>'+num(c.priced_products)+' fiyatlı</small></td></tr>').join('');
  $('hiSourceCount').textContent=monitored.length+' kaynak';
  $('hiSources').innerHTML=monitored.map(sourceRow).join('');
}
function renderCampaigns(){
  const rows=state.data.campaigns||[],labels={active:'Aktif',expired:'Süresi doldu',unconfirmed:'Geçerlilik teyidi gerekli'};
  $('hiCampaignPanel').hidden=state.family==='fwa';
  $('hiCampaignCount').textContent=rows.length+' kayıt • '+rows.filter(c=>c.availability==='active'&&!c.stale).length+' güncel aktif';
  $('hiCampaigns').innerHTML=rows.map(c=>'<details class="hi-note"><summary><b>'+esc(c.provider+' • '+c.name)+'</b> <span class="status '+(c.availability==='active'&&!c.stale?'ok':'warn')+'">'+esc(c.stale?'Son doğrulanmış • '+(labels[c.availability]||''):labels[c.availability]||'Geçerlilik teyidi gerekli')+'</span></summary><p>'+esc(c.campaign_text)+'</p><small>'+(c.expires_at?'Bitiş: '+esc(c.expires_at)+' • ':'')+'Son kontrol: '+dt(c.verified_at)+'</small> '+link(c.url||c.source_url,'Kampanya kaynağı')+'</details>').join('')||'<p class="hi-help">Henüz yayımlanmış kampanya yok.</p>';
}
function populateFilters(monitored){
  const fam=state.data.products.filter(x=>(x.product_family||'fixed')===state.family);
  const providers=[...new Set([...monitored,...fam].map(x=>x.provider).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'tr'));
  if(!providers.includes(state.provider))state.provider='Tümü';
  $('hiProvider').innerHTML='<option>Tümü</option>'+providers.map(x=>'<option>'+esc(x)+'</option>').join('');$('hiProvider').value=state.provider;
  $('hiTech').innerHTML='<option>Tümü</option>'+[...new Set(fam.map(x=>x.technology).filter(Boolean))].sort().map(x=>'<option>'+esc(x)+'</option>').join('');$('hiTech').value=state.tech;
}
function renderSocial(){
  const country=$('hiAdCountry')?.value||'CY',rows=state.data.social||[],admin=isAdmin();
  $('hiSocialCards').innerHTML=rows.map(s=>{
    const u=new URL(s.ad_library_url);u.searchParams.set('country',country);
    const last=state.observations.find(x=>x.brand===s.brand);
    return '<article class="hi-social-card"><h3>'+esc(s.brand)+'</h3><p>'+link(u.href,admin?(s.ad_library_type==='verified_page'?'Ad Library • Doğrulanmış sayfa':'Ad Library • Marka araması'):'Reklamları aç')+'</p>'+(s.facebook?'<p>'+link(s.facebook,'Facebook')+'</p>':admin?'<p>Facebook doğrulanmadı</p>':'')+(s.instagram?'<p>'+link(s.instagram,'Instagram')+'</p>':admin?'<p>Instagram doğrulanmadı</p>':'')+(s.additional_social_links||[]).map(x=>'<p>'+link(x.url,'Diğer '+(x.platform==='instagram'?'Instagram':'Facebook')+' hesabı')+'</p>').join('')+(admin?(s.research_note?'<p>'+esc(s.research_note)+'</p>':'')+'<small>'+(last?'Son manuel gözlem '+dt(last.created_at):'Henüz manuel gözlem yok')+'</small><button class="btn" data-admin-only data-observe="'+esc(s.brand)+'" data-url="'+esc(s.facebook||u.href)+'">Gözlem ekle</button>':'')+'</article>';
  }).join('');
  if(!admin||!$('hiObservationBrand'))return;
  const prev=$('hiObservationBrand').value;$('hiObservationBrand').innerHTML=rows.map(s=>'<option>'+esc(s.brand)+'</option>').join('');if(prev)$('hiObservationBrand').value=prev;
}
function renderObservations(){
  if(!isAdmin()||!$('hiObservations'))return;
  $('hiObservations').innerHTML=state.observations.length?state.observations.map(x=>'<div class="hi-note"><div><b>'+esc(x.brand)+'</b> • '+esc({ad:'Reklam',post:'Paylaşım',page:'Sayfa'}[x.kind]||x.kind)+' <small>'+dt(x.created_at)+'</small></div><p>'+esc(x.note)+'</p>'+link(x.source_url,'Kaynağı aç')+'</div>').join(''):'<p class="hi-help">Henüz kaydedilmiş gözlem yok. Reklam veya paylaşım bağlantısını açıp gördüklerinizi kaydedebilirsiniz.</p>';
}
async function loadSocial(){
  await accessReady();if(!isAdmin())return;
  try{const r=await fetch('/api/home-internet/social-observations',{cache:'no-store'});if(!r.ok)throw new Error('Gözlem geçmişi alınamadı');const data=await r.json();state.observations=data.rows||[];state.socialLoaded=true;renderSocial();renderObservations()}
  catch(e){$('hiObservations').textContent=e.message}
}
async function saveObservation(e){
  e.preventDefault();await accessReady();if(!isAdmin())return;const button=$('hiSaveObservation');button.disabled=true;$('hiObservationStatus').textContent='Kaydediliyor…';
  try{
    const r=await fetch('/api/home-internet/social-observations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({brand:$('hiObservationBrand').value,kind:$('hiObservationKind').value,source_url:$('hiObservationUrl').value,note:$('hiObservationNote').value})});
    const data=await r.json();if(!r.ok)throw new Error(data.error||'Kaydedilemedi');
    state.observations.unshift(data.row);$('hiObservationNote').value='';$('hiObservationStatus').textContent='Gözlem kaydedildi.';renderSocial();renderObservations();
  }catch(e){$('hiObservationStatus').textContent=e.message}finally{button.disabled=false}
}
function render(){
  if(!state.data)return;
  const keys=new Set(state.data.products.map(x=>x.product_key));state.selected=new Set([...state.selected].filter(k=>keys.has(k)));
  $('home-internet-section').querySelectorAll('[data-family]').forEach(b=>{b.classList.toggle('active',b.dataset.family===state.family);b.setAttribute('aria-pressed',String(b.dataset.family===state.family))});
  const monitored=state.data.sources.filter(isMonitored);
  renderKpis();renderChanges();populateFilters(monitored);renderProducts();renderCompare();renderCampaigns();renderCoverage(monitored);renderSocial();renderObservations();
  const times=[...monitored.filter(x=>isAdmin()||x.status==='ok').map(x=>x.captured_at),...state.data.products.map(x=>x.verified_at)].filter(Boolean).sort();$('hiUpdated').textContent=(isAdmin()?'Son tarama ':'Son güncelleme ')+dt(times.at(-1));
  $('hiFreshness').textContent=!isAdmin()&&(state.data.products.some(x=>x.stale)||monitored.some(x=>x.status!=='ok'))?'Bazı paketlerin güncelliği henüz doğrulanamadı. Son bilinen teklifler gösteriliyor.':'';
  setView(state.view);
}
function setView(view){
  if(!['tracking','compare','social'].includes(view))return;state.view=view;
  $('home-internet-section').querySelectorAll('[data-view]').forEach(b=>{b.classList.toggle('active',b.dataset.view===view);b.setAttribute('aria-pressed',String(b.dataset.view===view))});
  $('hiMarketViews').hidden=view==='social';$('hiSocialView').hidden=view!=='social';
  $('hiTrackingTop').hidden=view!=='tracking';$('hiTrackingBottom').hidden=view!=='tracking';$('hiCompareView').hidden=view!=='compare';
  if(view==='social'&&state.data&&!state.socialLoaded&&isAdmin())loadSocial();
  if(view==='social'&&window.AdVisualUI)window.AdVisualUI.mountHome();
}
function setFamily(family){state.family=family==='fwa'?'fwa':'fixed';state.provider='Tümü';state.tech='Tümü';state.changeProvider='Tümü';state.changeCategory='all';resetChangeLimits();render()}
async function fetchMarket(days,force,requestId){
  const url='/api/home-internet?days='+days+'&view=browser'+(force?'&refresh=1':'');
  for(let attempt=0;attempt<2;attempt++){
    if(requestId!==state.requestId)return null;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),force?180000:20000);
    state.controller=controller;
    try{
      const response=await fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
      if(!response.ok){
        const messages={401:'Oturum süresi doldu. Tekrar giriş yapın.',403:'Bu veriye erişim izni alınamadı.',428:'İlk giriş parolanızı değiştirdikten sonra tekrar giriş yapın.'};
        throw Object.assign(new Error(messages[response.status]||'Ev interneti verisi şu anda alınamıyor. Yenile ile tekrar deneyin.'),{retryable:[408,502,503,504].includes(response.status)});
      }
      return await response.json();
    }catch(error){
      if(requestId!==state.requestId)return null;
      const network=error.name==='TypeError'||error.name==='AbortError';
      if(!force&&attempt===0&&(network||error.retryable)){
        $('hiMessage').textContent='Bağlantı kesildi; veriler yeniden yükleniyor…';
        await new Promise(resolve=>setTimeout(resolve,750));
        continue;
      }
      if(network)throw new Error(error.name==='AbortError'?'Veri bağlantısı zaman aşımına uğradı. Yenile ile tekrar deneyin.':'Ev interneti verisi sunucudan alınamadı. Bağlantınızı kontrol edip Yenile ile tekrar deneyin.');
      if(error.name==='SyntaxError')throw new Error('Sunucudan geçerli veri alınamadı. Yenile ile tekrar deneyin.');
      throw error;
    }finally{clearTimeout(timer);if(state.controller===controller)state.controller=null;}
  }
}
async function load(force=false){
  await accessReady();force=force&&isAdmin();ensure();
  if(state.loading&&(force||state.requestDays===state.days))return state.loadPromise;
  const requestId=++state.requestId,days=state.days;state.controller?.abort();state.requestDays=days;state.loading=true;state.scanning=force;
  $('home-internet-section').querySelectorAll('[data-hi-days]').forEach(b=>{b.disabled=force});
  $('hiTrackingTop').setAttribute('aria-busy','true');
  const button=$('hiScanBtn');button.disabled=true;button.textContent=force?'Taranıyor…':'Yükleniyor…';$('hiMessage').textContent='';
  state.loadPromise=(async()=>{
    try{
      const data=await fetchMarket(days,force,requestId);if(requestId!==state.requestId)return;state.data=data;$('hiMessage').textContent='';render();
    }catch(e){
      if(requestId!==state.requestId)return;
      $('hiMessage').textContent=e.message+(state.data?' Önceki '+(state.data.window_days||state.data.days||30)+' günlük kayıtlar gösteriliyor.':'');
      if(state.data){state.days=state.data.window_days||state.data.days||30;renderChanges()}
      else{$('hiChangeStatus').textContent='Değişiklik geçmişi alınamadı.';$('hiChanges').innerHTML=$('hiChangeFeed').innerHTML='<div class="empty">Kayıtlar yüklenemedi. Yeniden deneyin.</div>'}
    }finally{
      if(requestId===state.requestId){state.loading=false;state.scanning=false;$('home-internet-section').querySelectorAll('[data-hi-days]').forEach(b=>{b.disabled=false});$('hiTrackingTop').setAttribute('aria-busy','false');button.disabled=false;button.textContent=isAdmin()?'Şimdi Tara':'Yenile'}
    }
  })();
  return state.loadPromise;
}
window.HomeInternetUI={ensure,load,scan:()=>load(true),setFamily,setView,selectDays};
async function init(){await accessReady();ensure();if(location.hash==='#home')load()}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
