import * as cheerio from 'cheerio';
import {parseAmount as n} from './isp-economics.js';

const clean=v=>String(v||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
function document(html){
  const $=cheerio.load(html);
  $('script,style,noscript,svg,header,footer,nav').remove();
  $('br').replaceWith(' ');$('td,th,li,p,h1,h2,h3,h4,h5,h6').append(' ');
  return $;
}
function base(source,row){
  return {source_slug:source.slug,provider:source.provider,brand:source.provider,
    ownership_group:source.ownership_group,company_ids:source.company_ids,source_url:source.url,product_url:source.url,
    technology:source.technology,product_family:'fixed',market_segment:source.market_segment||'residential',
    speed_down_mbps:null,speed_up_mbps:null,unlimited:null,data_limit_gb:null,
    duration_months:null,install_fee_try:null,features:[],...row};
}
// Read JSON literals only. Never execute JavaScript supplied by a monitored site.
export function jsonLiteral(text,start){
  let depth=0,quote=false,escape=false;
  for(let i=start;i<text.length;i++){
    const ch=text[i];
    if(quote){if(escape)escape=false;else if(ch==='\\')escape=true;else if(ch==='"')quote=false;continue}
    if(ch==='"'){quote=true;continue}
    if(ch==='{'||ch==='[')depth++;
    if(ch==='}'||ch===']'){depth--;if(!depth)return JSON.parse(text.slice(start,i+1))}
  }
  throw new Error('Eksik paket JSON verisi');
}
// The Nethouse catalogue now renders one selected term per list item. The
// approximate monthly equivalent and other cards' prices are never offers.
function nethouseCards(html,source){
  const $=cheerio.load(html);
  $('script,style,noscript,svg,template,nav,footer').remove();
  $('br,div,li,p,h1,h3,span,strong').append(' ');
  const text=clean($('body').text());
  if(!/Nethouse (?:Ev İnterneti|İnternet Paketleri)/i.test(text))return null;
  const totals=[...text.matchAll(/\b(\d+)\s*paket\b|Tümünü Görüntüle\s*\((\d+)\)/gi)].map(m=>Number(m[1]||m[2]));
  const rows=new Map();
  for(const heading of $('li h3').toArray()){
    const card=$(heading).closest('li'),name=clean($(heading).text());
    const label=name.match(/^(NET(?:-D[İI]G[İI])?|PLUS|OYUNCU|ADSL|VDSL|AIRFIBER)\s+(\d+)(?:\/(\d+))?\b/i);
    if(!label)continue;
    const raw=clean(card.text());
    const prices=[...raw.matchAll(/(?:^|\s)(\d+(?:\.\d{3})*(?:,\d{1,2})?)\s*₺\s*(\d+)\s*Ay\s+toplam/gi)];
    const down=n(raw.match(/(\d+)\s*Mbps\s*İndirme Hızı/i)?.[1]);
    const up=n(raw.match(/(\d+)\s*Mbps\s*Yükleme Hızı/i)?.[1]);
    const gift=raw.match(/(\d+)\s*Ay Alana (\d+)\s*Ay Bedava/i);
    if(card.find('h3').length!==1||prices.length!==1||!down||down!==Number(label[2])||(label[3]&&up!==Number(label[3])))return [];
    const duration=Number(prices[0][2]),total=n(prices[0][1]),type=label[1];
    if(!duration||!total||(gift&&Number(gift[1])!==duration))return [];
    const technology=/^AIRFIBER/i.test(type)?'Airfiber':/^[AV]DSL/i.test(type)?type.toUpperCase():'WDSL';
    const links=card.find('a[href]').filter((_,a)=>/Şimdi Başvur/i.test(clean($(a).text())));
    if(links.length!==1)return [];
    const href=links.attr('href');
    if(!URL.canParse(href,source.url))return [];
    const url=new URL(href,source.url),id=url.searchParams.get('paket');
    if(url.origin!==new URL(source.url).origin||url.username||url.password)return [];
    // Airfiber applications open a shared address form without a package ID.
    if(technology!=='Airfiber'||id!==null){
      if(url.pathname!=='/basvuru'||!/^\d+$/.test(id)||url.searchParams.getAll('paket').length!==1)return [];
    }
    const key=source.slug+'|'+(id||[technology,name,duration].join('|'));
    if(rows.has(key))return [];
    rows.set(key,base(source,{name,technology,product_key:key,product_url:id?url.href:source.url,
      speed_down_mbps:down,speed_up_mbps:up,duration_months:duration,bonus_months:Number(gift?.[2]||0),
      total_price_try:total,install_fee_try:/Ücretsiz Kurulum/i.test(raw)?0:null,unlimited:/Limitsiz/i.test(raw)?true:null,raw_text:raw}));
  }
  // A truncated catalogue would otherwise manufacture package removals.
  return totals.length&&totals.every(count=>count===rows.size)?[...rows.values()]:[];
}
export function parseNetonline(html,source){
  if(source.slug==='nethouse-home'){
    const cards=nethouseCards(html,source);
    if(cards!==null)return cards;
  }
  const datasets=[];
  for(const m of html.matchAll(/(?:const|let|var)\s+(?:o_services|a_all_services|a_wdsl_hizmet|a_adsl_hizmet|a_vdsl_hizmet)\s*=\s*/g)){
    const at=m.index+m[0].length,tail=html.slice(at);
    if(tail.startsWith('JSON.parse(')){
      const literal=tail.match(/^JSON\.parse\('((?:\\.|[^'\\])*)'\)/);
      if(literal)datasets.push(JSON.parse(literal[1].replace(/\\'/g,"'")));
    }else if(/^[{[]/.test(tail))datasets.push(jsonLiteral(html,at));
  }
  const out=[],seen=new Set();
  function walk(value,parent={},type='',depth=0){
    if(depth>8||!value||typeof value!=='object')return;
    if(Array.isArray(value)){for(const x of value)walk(x,parent,type,depth+1);return}
    if(value.a_packages){for(const x of value.a_packages)walk(x,value,value.s_service_type_ask?.[0]||type,depth+1);return}
    if(value.i_internet_service_id!=null&&value.i_internet_service_price!=null){
      const id=String(value.i_internet_service_id);if(seen.has(id))return;seen.add(id);
      const name=clean(value.srvname||value.s_internet_service_name||parent.s_cat_desc||value.s_cat_desc);
      const tech=String(value.s_type_service||type||source.technology).replace(/_/g,' ').toUpperCase();
      const day=Number(value.i_rms_day_type)===1||/Gün/i.test(value.s_time_without_campaign||value.s_month_without_campaign||'');
      const duration=n(value.i_time_without_campaign??value.i_month_without_campaign);
      const bonus=n(value.i_time_without_campaign_diff??value.i_month_without_campaign_diff)||0;
      const description=parent.j_desc?.o_data?.map(x=>x.s_text).join(' ')||parent.s_desc||'';
      const raw=clean([name,value.s_radio_label,value.s_internet_service_price_description,value.s_label_notice_for_application_dropdown,description].join(' '));
      const install=raw.match(/kurulum\s*(?:bedeli|ücreti)?\s*:\s*([\d.,]+)/i);
      const displayed=clean(value.a_special_options?.s_speed_desc||value.s_speed_desc||'');
      const internalSpeed=n(value.i_speed??parent.i_speed);
      const speed=n(displayed.match(/(\d+(?:[.,]\d+)?)\s*(?:Mbps|Mbit)/i)?.[1])||internalSpeed;
      const options=Array.isArray(value.a_service_options)?value.a_service_options.filter(x=>typeof x==='string'):[];
      if(!name||!(n(value.i_internet_service_price)>0)||!(duration>0))return;
      out.push(base(source,{name,technology:tech,speed_down_mbps:speed,unlimited:options.some(x=>/Sınırsız|Limitsiz|Kotasız/i.test(x))?true:null,
        speed_up_mbps:n((raw.match(/upload\s*h[ıi]z[ıi]\s*(\d+(?:[.,]\d+)?)/i)||[])[1]),
        duration_months:day?null:duration,duration_days:day?duration:null,bonus_months:day?0:bonus,bonus_days:day?bonus:0,
        total_price_try:n(value.i_internet_service_price),install_fee_try:install?n(install[1]):null,
        features:[...options,clean(value.s_internet_service_price_description),displayed,internalSpeed!==speed?'Kaynak hız açıklaması esas alındı':null,day?'Gün bazlı paket; aylık eşdeğer 30 gün üzerinden hesaplanır':null].filter(Boolean),
        raw_text:raw,product_key:source.slug+'|'+id}));
      return;
    }
    for(const [k,v] of Object.entries(value))if(v&&typeof v==='object')walk(v,parent,/^(?:wdsl|adsl|vdsl|fiber|wdsl_plus)$/.test(k)?k:type,depth+1);
  }
  datasets.forEach(d=>walk(d));return out;
}
function haypem(html,source){
  const $=document(html),out=[];
  // Current site publishes each technology in its own tabular panel.
  $('#paketler .panel').each((_,panel)=>{
    const title=clean($(panel).find('h3').first().text());
    const technology=/apartman/i.test(title)?'Apartman WDSL':/platinium/i.test(title)?'WDSL Plus':title;
    for(const row of tables($.html(panel),{...source,technology}))out.push({...row,
      name:title+' '+row.speed_down_mbps+' Mbps',unlimited:/fiber/i.test(title)?null:true,
      features:['KDV dahil','Kurulum ve altyapı uygunluğu kaynak koşullarına tabidir']});
    if(/fiber/i.test(title))$(panel).find('tbody tr').each((__,tr)=>{
      const raw=clean($(tr).text()),speed=n(raw.match(/(\d+)\s*Mbps/i)?.[1]);
      if(speed&&/iletişim/i.test(raw))out.push(base(source,{name:title+' '+speed+' Mbps',technology,
        speed_down_mbps:speed,price_status:'quote',raw_text:raw}));
    });
  });
  if(out.length)return out;
  $('.card').each((_,card)=>{
    const h=clean($(card).find('h3').first().text()),section=clean($(card).closest('section').find('h2').first().text());
    const speed=n((h.match(/(\d+)\s*(?:Mbps|$)/i)||[])[1]);if(!speed)return;
    const technology=/fiber/i.test(section)?'Fiber':/vdsl/i.test(section)?'VDSL':/adsl/i.test(section)?'ADSL':/apartman/i.test(section)?'Apartman WDSL':/plus/i.test(section)?'WDSL Plus':'WDSL';
    const name=technology+' '+h,raw=clean($(card).text()),rows=[];
    for(const m of raw.matchAll(/(\d+)\s*(?:\+\s*(\d+))?\s*Ay\s*[–—-]\s*([\d.,]+)\s*₺/gi))
      rows.push(base(source,{name,technology,speed_down_mbps:speed,duration_months:Number(m[1]),bonus_months:Number(m[2]||0),total_price_try:n(m[3]),raw_text:raw,unlimited:true,features:['KDV dahil','Kablo/modem koşulları kaynakta belirtilir']}));
    if(!rows.length&&/iletişime|Teklif al/i.test(raw))rows.push(base(source,{name,technology,speed_down_mbps:speed,price_status:'quote',raw_text:raw}));
    out.push(...rows);
  });return out;
}
function tables(html,source){
  const $=document(html),out=[];
  $('table').each((ti,table)=>{
    const headers=$(table).find('tr').first().find('td,th').map((_,x)=>clean($(x).text())).get();
    const terms=headers.map(t=>{const m=t.match(/(\d+)\s*(?:\+\s*(\d+)\s*)?(?:ay|month)/i);return m?{d:Number(m[1]),b:Number(m[2]||0)}:null});
    let tech=source.technology;
    if(source.slug==='enson-adsl'||source.parser==='analiz')tech=ti===0?'ADSL':'VDSL';
    $(table).find('tr').each((_,tr)=>{
      const cells=$(tr).find('td,th').map((__,td)=>clean($(td).text())).get();
      const speed=n((cells[0]?.match(/(\d+(?:[.,]\d+)?)\s*(?:Mbit|Mbps|Mb)/i)||[])[1]);
      if(!speed)return;
      for(let i=1;i<cells.length;i++){
        const t=terms[i],price=n(cells[i]);if(!t||!(price>0))continue;
        out.push(base(source,{name:(source.product_prefix||tech)+' '+speed+' Mbps',technology:tech,speed_down_mbps:speed,
          speed_up_mbps:source.parser==='extend-pricing'?n(cells[0]?.match(/\/\s*(\d+(?:[.,]\d+)?)\s*(?:Mbit|Mbps|Mb)/i)?.[1]):null,
          duration_months:t.d,bonus_months:t.b,total_price_try:price,raw_text:cells.join(' | '),
          features:source.parser==='enson'?['Adil kullanım ve aktivasyon koşullarını kontrol edin']:[]}));
      }
    });
  });return out;
}
function extendPricing(html,source){
  const $=document(html),text=clean($.root().text());
  const install=text.match(/1 ve 3 aylık aboneliklerde\s*([\d.,]+)\s*TL\s*kurulum/i);
  const game=source.slug==='extend-gamepack';
  return tables(html,source).map(row=>({...row,
    unlimited:/Adil Kullanım Kotası Yok|Unlimited/i.test(text)?true:null,
    install_fee_try:game?(row.duration_months>=6&&/6 AY VE YILLIKLARDA KURULUM ÜCRETİ YOK/i.test(text)?0:null):
      source.technology==='WDSL'&&row.duration_months<=3&&install?n(install[1]):null,
    features:[/KDV Dahil/i.test(text)?'KDV dahil':null,game?'Noktadan noktaya bağlantı; 3 aylık pakette kurulum ve depozito ayrıca':null].filter(Boolean),
    product_key:[source.slug,row.speed_down_mbps,row.duration_months,row.bonus_months].join('|')
  }));
}
function xrealnet(html,source){
  const $=document(html),out=[];
  $('h3').each((_,h)=>{
    const name=clean($(h).text()),speed=n(name.match(/^(\d+)\s*Mbps Kablosuz/i)?.[1]);
    if(!speed)return;
    let card=$(h);
    while(card.length&&!/₺\s*[\d.,]+\s*\/\s*Aylık/i.test(clean(card.text())))card=card.parent();
    const raw=clean(card.text()),price=n(raw.match(/₺\s*([\d.,]+)\s*\/\s*Aylık/i)?.[1]);
    if(!price||card.find('h3').filter((i,x)=>/Mbps Kablosuz/i.test($(x).text())).length>1)return;
    out.push(base(source,{name,technology:'WDSL',speed_down_mbps:speed,
      speed_up_mbps:n(raw.match(/(\d+)\s*Mbps[^\d]{0,20}Upload/i)?.[1]),
      duration_months:1,total_price_try:price,unlimited:/Limitsiz|Kotasız/i.test(raw)?true:null,
      features:[/Taahhütsüz/i.test(raw)?'Taahhütsüz':null].filter(Boolean),raw_text:raw}));
  });return out;
}
function comtech(html,source){
  const $=document(html),text=clean($.root().text());
  if(source.technology==='Fiber'){
    if(!/Comtech/i.test(text)||!/fiber [iİı]nternet/i.test(text))return [];
    return [base(source,{name:'Comtech FiberNet',technology:'Fiber',price_status:'not_published',
      unlimited:/kotasız/i.test(text)?true:null,features:['Fiyat ve paket hızları yayımlanmıyor; adres bazında teyit gerekli'],raw_text:text.slice(0,1800)})];
  }
  const install=text.match(/Yıllık dışındaki aboneliklerde[^\d]{0,30}([\d.,]+)\s*TL\s*kurulum/i);
  const router=text.match(/cihaz bedeli KDV dahil\s*([\d.,]+)\s*USD/i);
  return tables(html,source).map(row=>({...row,
    unlimited:/Kotasız/i.test(text)?true:null,
    install_fee_try:row.duration_months===12&&/Yıllık abonelikte kurulum bedeli alınmaz/i.test(text)?0:install?n(install[1]):null,
    features:[/KDV Dahil/i.test(text)?'KDV dahil':null,router?'Router ayrıca; kaynakta önerilen cihaz '+router[1]+' USD, TL karşılığına çevrilmedi':null].filter(Boolean)
  }));
}
function netonlineBusiness(html,source){
  const $=document(html),text=clean($.root().text());
  if(!/DEDİKE\s+BAĞLANTI/i.test(text))return [];
  const rows=[base(source,{name:'Kurumsal Dedike Bağlantı',technology:'Dedike',market_segment:'business',price_status:'quote',
    unlimited:/adil kullanım kotası uygulanmaz/i.test(text)?true:null,
    features:['Simetrik, noktadan noktaya bağlantı','Hız ve fiyat için kurumsal teklif gerekli'],raw_text:text.slice(0,1800)})];
  if($('select[name="s_kurumsal_basvur_hizmet"] option').toArray().some(o=>clean($(o).text())==='Fiber'))
    rows.push(base(source,{name:'Kurumsal Fiber',technology:'Fiber',market_segment:'business',price_status:'quote',
      features:['Resmî kurumsal hizmet seçeneklerinde listeleniyor','Hız ve fiyat için kurumsal teklif gerekli'],raw_text:'Kurumsal hizmet seçeneği: Fiber'}));
  return rows;
}
export function parseFixnetCampaigns(html,source,now=new Date()){
  const $=document(html),campaigns=[];
  if(!/^Kampanyalar$/i.test(clean($('h1').first().text())))return {campaigns_verified:false,campaigns};
  $('h3').each((_,h)=>{
    const card=$(h).parent();if(!card.hasClass('group'))return;
    const name=clean($(h).text()),raw=clean(card.text());if(!name)return;
    const date=raw.match(/(\d{2})\.(\d{2})\.(\d{4})/);
    const expires_at=date?`${date[3]}-${date[2]}-${date[1]}`:null;
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Famagusta'}).format(now);
    const expired=/Süresi Doldu|Kampanya Sona Erdi/i.test(raw)||expires_at&&expires_at<today;
    const url=card.find('a[href*="/kampanya"]').first().attr('href');
    campaigns.push({name,source_slug:source.slug,provider:source.provider,source_url:source.url,
      product_key:source.slug+'|campaign|'+name.toLocaleLowerCase('tr-TR'),
      url:url?new URL(url,source.url).href:source.url,
      availability:expired?'expired':expires_at?'active':'unconfirmed',expires_at,
      campaign_text:raw.slice(0,6000)});
  });
  const empty=/henüz.{0,25}kampanya|kampanya bulunma/i.test(clean($.root().text()));
  return {campaigns_verified:campaigns.length>0||empty,campaigns};
}
function surface(html,source){
  const $=document(html),out=[];
  $('table tr').each((_,tr)=>{
    const cells=$(tr).find('td').map((__,td)=>clean($(td).text())).get();
    const speed=n(($(tr).attr('onclick')||'').match(/'(\d+)mbps'/i)?.[1]);
    const term=cells[0]?.match(/(\d+)\s*months?(?:\s*\+\s*(\d+))?/i),price=n(cells[1]);
    if(!speed||!term||!(price>0))return;
    out.push(base(source,{name:'WDSL '+speed+' Mbps',technology:'WDSL',speed_down_mbps:speed,
      duration_months:Number(term[1]),bonus_months:Number(term[2]||0),total_price_try:price,raw_text:cells.join(' | ')}));
  });return out;
}
function primenet(html,source){
  const $=document(html),out=[];
  $('article.pricecard').each((_,el)=>{
    const raw=clean($(el).text()),name=clean($(el).find('h3').text());
    const speed=n($(el).find('.speed').text().match(/(\d+(?:[.,]\d+)?)\s*Mbit/i)?.[1]);
    const term=clean($(el).find('.period').text()).match(/^(\d+)\s*(?:\+\s*(\d+))?\s*Ay$/i);
    const price=n($(el).find('.price').text()),technology=clean($(el).find('.pkgtype').text()).toUpperCase();
    if(!name||!speed||!term||!(price>0)||!['WDSL','ADSL','VDSL'].includes(technology))return;
    out.push(base(source,{name,technology,speed_down_mbps:speed,duration_months:Number(term[1]),
      bonus_months:Number(term[2]||0),total_price_try:price,unlimited:/Kotasız|Sınırsız/i.test(raw)?true:null,raw_text:raw}));
  });
  if(out.length)return out;
  $('.w-pricing-item').each((_,el)=>{
    const raw=clean($(el).text()),title=clean($(el).find('.w-pricing-item-title').text()),speed=n(raw.match(/(\d+)\s*MBit/i)?.[1]);
    if(!speed)return;const tech=/ADSL/i.test(title)?'ADSL':'WDSL',name=tech==='ADSL'?'ADSL '+speed+' Mbps':title;
    for(const m of raw.matchAll(/([\d.,]+)\s*₺\s*\/\s*(\d+)\s*Aylık(?:\s*\+\s*(\d+)\s*Ay Hediye)?/gi))
      out.push(base(source,{name,technology:tech,speed_down_mbps:speed,speed_up_mbps:n(raw.match(/(\d+)\s*MBIT UPLOAD/i)?.[1]),
        duration_months:Number(m[2]),bonus_months:Number(m[3]||0),total_price_try:n(m[1]),install_fee_try:/Ücretsiz Kurulum/i.test(raw)?0:null,unlimited:/Kotasız/.test(raw)?true:null,raw_text:raw}));
  });return out;
}
function royalnet(html,source){
  const $=document(html),text=clean($.root().text()),out=[];
  const re=/(\d+)\s*Mbit\s+((?:[\d.,]+\s*₺\s*\d+\s*(?:\+\s*\d+\s*)?AY\s*)+)\s*\d+\s*Mbit\s*İnd[İi]rme\s*(\d+)\s*Mbit/gi;
  for(const m of text.matchAll(re))for(const p of m[2].matchAll(/([\d.,]+)\s*₺\s*(\d+)\s*(?:\+\s*(\d+)\s*)?AY/gi))
    out.push(base(source,{name:'WDSL '+m[1]+' Mbps',technology:'WDSL',speed_down_mbps:Number(m[1]),speed_up_mbps:Number(m[3]),unlimited:true,
      duration_months:Number(p[2]),bonus_months:Number(p[3]||0),total_price_try:n(p[1]),raw_text:m[0]}));
  return out;
}
function goldsurf(html,source){
  const $=document(html),text=clean($.root().text()),out=[];
  // The new site labels each table with the package and each row with its
  // exact paid term and optional free months. Never scan across table cells.
  const seen=new Set();
  for(const el of $('table').toArray()){
    const table=$(el),caption=clean(table.find('caption').text());
    const title=caption.replace(/\s+paket fiyatları$/i,'')||
      (table.parent().find('table').length===1?clean(table.parent().find('h3').text()):'');
    const speed=n(title.match(/^(\d+)\s*Mbit$/i)?.[1]);
    if(!speed&&!/^(Basic|Gold|Premium)$/i.test(title)){
      if(/paket fiyatları$/i.test(caption))return [];
      continue;
    }
    const name=speed?'ADSL '+speed+' Mbps':title;
    const rows=table.find('tr').filter((_,row)=>$(row).find('td').length>0);
    if(!rows.length)return [];
    for(const row of rows.toArray()){
      const cells=$(row).children('th,td').map((_,cell)=>clean($(cell).text())).get();
      const term=cells[0]?.match(/^(\d+)\s*ay(?:\s*\+\s*(\d+)\s*ay)?$/i);
      const price=n(cells[1]?.match(/^₺\s*(\d+(?:\.\d{3})*(?:,\d{1,2})?)$/)?.[1]);
      if(cells.length!==2||!Number(term?.[1])||!price)return [];
      const duration=Number(term[1]),key=[source.slug,name,duration].join('|');
      if(seen.has(key))return [];
      seen.add(key);
      out.push(base(source,{name,technology:speed?'ADSL':'WDSL',product_key:key,speed_down_mbps:speed,
        duration_months:duration,bonus_months:Number(term[2]||0),total_price_try:price,raw_text:[name,...cells].join(' ')}));
    }
  }
  if(out.length)return out;
  for(const name of ['Premium','Gold']){
    const start=text.indexOf(name+' 12 Ay'),end=text.indexOf('Kapat',start);
    if(start<0||end<start)continue;const raw=text.slice(start,end);
    const annual=raw.match(/12 Ay\s*\+\s*(\d+)\s*Ay[\s\S]*?₺\s*([\d.,]+)/i);
    if(annual)out.push(base(source,{name,technology:'WDSL',duration_months:12,bonus_months:Number(annual[1]),total_price_try:n(annual[2]),raw_text:raw}));
    for(const p of raw.matchAll(/(\d+)\s*Aylık\s+([\d.,]+)\s*TL/gi))out.push(base(source,{name,technology:'WDSL',duration_months:Number(p[1]),total_price_try:n(p[2]),raw_text:raw}));
  }
  for(const m of text.matchAll(/(\d+)\s*Mbit\s+12 Ay\s*₺\s*([\d.,]+)/gi))out.push(base(source,{name:'ADSL '+m[1]+' Mbps',technology:'ADSL',speed_down_mbps:Number(m[1]),duration_months:12,total_price_try:n(m[2]),raw_text:m[0]}));
  return out;
}
function joker(html,source){
  const $=document(html),out=[];
  $('a[href*="/apply?"]').each((_,a)=>{
    const url=new URL($(a).attr('href'),source.url),id=url.searchParams.get('package'),duration=Number(url.searchParams.get('duration'));
    if(url.origin!==new URL(source.url).origin||!id||![1,3,6,12].includes(duration))return;
    const card=$(a).parents().filter((__,el)=>$(el).find('h3').length===1).first();
    const name=clean(card.find('h3').text()),raw=clean(card.text());
    const speedText=raw.split('Yükleme Hızı')[1]||'';
    const speeds=[...speedText.matchAll(/(\d+)\s*Mbps/gi)].map(m=>Number(m[1]));
    const price=raw.match(/₺\s*([\d.,]+)\s*\/\s*(\d+)\s*ay/i);
    if(!name||!price||Number(price[2])!==duration||speeds.length<2||!(n(price[1])>0))return;
    out.push(base(source,{name,technology:'WDSL',speed_down_mbps:speeds[0],speed_up_mbps:speeds[1],
      duration_months:duration,total_price_try:n(price[1]),unlimited:/Sınırsız|Kotasız/i.test(raw)?true:null,
      product_key:[source.slug,id,duration].join('|'),raw_text:raw}));
  });
  return out;
}
function flynet(html,source){
  const $=document(html),out=[];
  // The public site identifies three package families. Its price list is an
  // image: never infer a numeric price, a single speed or a term from a range.
  $('h1,h2,h3,h4').each((_,h)=>{
    const name=clean($(h).text());if(!/^(FLY|PRO|ULTRA) Paket$/i.test(name))return;
    let container=$(h).parent();
    for(let i=0;i<4&&!container.find('li').length;i++)container=container.parent();
    if(container.find('h1,h2,h3,h4').length!==1)return;
    const raw=clean(container.text());if(!/Mbps/i.test(raw))return;
    out.push(base(source,{name,technology:'Sabit Genişbant',price_status:'not_published',
      market_segment:/ULTRA/i.test(name)?'business':'residential',unlimited:/Kotasız/i.test(raw)?true:null,
      features:[...container.find('li').map((_,li)=>clean($(li).text())).get(),'Fiyat listesi görselde; fiyat ve dönem doğrulaması gerekli'],raw_text:raw}));
  });return out;
}

export function parseServices(html,source){
  const $=document(html),out=[],seen=new Set();
  $('h1,h2,h3,h4').each((_,h)=>{
    const name=clean($(h).text());
    if(name.length>75||!/^(?:WDSL|ADSL|VDSL|Fiber(?:NET)?|Apartman|Kurumsal|İnternet Hizmetleri|VPN|Network|Uzak Mesafe)/i.test(name)||/Neden|Fiyat|Paketlerimiz/i.test(name)||seen.has(name))return;
    seen.add(name);const raw=clean($(h).parent().text()).slice(0,900);
    out.push(base(source,{name,technology:(name.match(/WDSL|ADSL|VDSL|Fiber/i)||[])[0]||source.technology,
      price_status:/teklif|iletişim|bilgi al/i.test(raw)?'quote':'not_published',raw_text:raw,features:['Fiyat yayımlanmıyor; kaynaktan teyit gerekli']}));
  });
  return out;
}

export function parseAlemPackages(records,source,campaigns=''){
  const gifts=new Map();
  for(const line of campaigns.split(/[\n•]/)){
    if(!/bedava|hediye|free/i.test(line))continue;
    const m=line.match(/(\d+)\s*(?:ay|months?)[^\d\r\n]{0,45}(\d+)\s*(?:ay|months?)/i);
    if(m)gifts.set(Number(m[1]),Number(m[2]));
  }
  const out=[];
  for(const r of records||[]){
    if(!['eco','pro'].includes(r.type))continue;
    const speed=n(r.package_name);if(!speed)continue;
    const name=(r.type==='eco'?'Eko':'Oyuncu ve Eğitim')+' '+speed+' Mbps';
    for(const [field,d] of [['price_one',1],['price_three',3],['price_six',6],['price_twelve',12]]){
      const total=n(r[field]);if(!(total>0))continue;
      out.push(base(source,{name,technology:'Sabit Genişbant',speed_down_mbps:speed,
        duration_months:d,bonus_months:gifts.get(d)||0,total_price_try:total,install_fee_try:0,
        features:[campaigns].filter(Boolean),raw_text:JSON.stringify(r),product_key:[source.slug,r.type,speed,d].join('|')}));
    }
  }
  return out;
}
function cypking(html,source){
  const $=document(html),text=clean($.root().text()),out=[];
  const re=/((?:APT|KING LUX|CYP İŞ)\s+\d+\s*MB)\s+(\d+)\s*MB\s*D\s*\/\s*(?:(\d+)\s*MB\s*Off-Peak\s*\/\s*)?(\d+)\s*MB\s*U\s+((?:[\d.,]+\s*TL\s*\/\s*\d+\s*(?:\+\s*\d+\s*)?Months?\s*)+)/gi;
  for(const m of text.matchAll(re))for(const term of m[5].matchAll(/([\d.,]+)\s*TL\s*\/\s*(\d+)\s*(?:\+\s*(\d+)\s*)?Months?/gi)){
    const business=m[1].startsWith('CYP');
    out.push(base(source,{name:m[1],technology:m[1].startsWith('APT')?'Apartman WDSL':'WDSL',
      market_segment:business?'business':'residential',speed_down_mbps:Number(m[2]),speed_up_mbps:Number(m[4]),
      unlimited:true,duration_months:Number(term[2]),bonus_months:Number(term[3]||0),total_price_try:n(term[1]),
      features:[m[3]?'Yoğun olmayan saat hızı: '+m[3]+' Mbps':null,'Kaynak hızları MB D / MB U olarak gösteriyor'].filter(Boolean),raw_text:m[0]}));
  }
  if(!out.length)$('#pricing .card-glow').each((_,el)=>{
    const name=clean($(el).find('h3').first().text()),raw=clean($(el).text());
    const speed=raw.match(/(\d+)\s*MB\s*D\s*\/\s*(?:(\d+)\s*MB\s*Off-Peak\s*\/\s*)?(\d+)\s*MB\s*U/i);
    if(!/^(APT|KING LUX|CYP İŞ)\s*\d+\s*MB$/i.test(name)||!speed)return;
    // The redesigned public cards publish speeds but no price or term.
    // Do not carry an old price onto an unpriced current offer.
    if(/[\d.,]+\s*(?:TL|₺)/i.test(raw))return;
    out.push(base(source,{name,technology:name.startsWith('APT')?'Apartman WDSL':'WDSL',
      market_segment:name.startsWith('CYP')?'business':'residential',speed_down_mbps:Number(speed[1]),speed_up_mbps:Number(speed[3]),
      unlimited:/Unlimited Data/i.test(raw)?true:null,price_status:'not_published',
      features:[speed[2]?'Yoğun olmayan saat hızı: '+speed[2]+' Mbps':null,'Güncel kaynakta fiyat ve dönem yayımlanmıyor'].filter(Boolean),raw_text:raw}));
  });
  return out;
}


export function parseTowernetBundle(html,source){
  const out=[];
  // Only the public plan literal grammar is accepted; bundled JavaScript is never evaluated.
  for(const group of html.matchAll(/\{id:\x60([a-z]+)\x60,label:\x60([^\x60]+)\x60,plans:\[((?:\{speed:\d+(?:\.\d+)?,prices:\[[\deE+.,nul\s-]+\]\},?)+)\]\}/g)){
    for(const plan of group[3].matchAll(/\{speed:(\d+(?:\.\d+)?),prices:(\[[\deE+.,nul\s-]+\])\}/g)){
      const prices=JSON.parse(plan[2]);if(prices.length!==4)throw new Error('Towernet dönem sayısı değişti');
      prices.forEach((total,i)=>{
        if(!(total>0))return;const adsl=group[1]==='adsl';
        out.push(base(source,{name:group[2]+' '+plan[1]+' Mbps',technology:adsl?'ADSL':'WDSL',
          speed_down_mbps:Number(plan[1]),unlimited:/limitsiz/i.test(group[2])?true:null,
          duration_months:[1,3,6,12][i],bonus_months:0,total_price_try:total,
          features:adsl?[]:['Kurulum: 100 USD; TL karşılığına çevrilmedi'],
          raw_text:group[2]+' '+plan[0],product_key:[source.slug,group[1],plan[1],[1,3,6,12][i]].join('|')}));
      });
    }
  }
  return out;
}
function extendBusiness(html,source){
  const $=document(html),text=clean($.root().text()),out=[];
  for(const [word,name,technology] of [['WDSL','Kurumsal WDSL','WDSL'],['FİBEROPTİK','Kurumsal Fiber','Fiber']]){
    if(text.includes(word)&&/site survey|keşif/i.test(text))out.push(base(source,{name,technology,market_segment:'business',price_status:'quote',
      features:['Yerinde keşif ile fiyatlandırma','Senkron bağlantı','Statik IP'],raw_text:text.slice(0,1800)}));
  }
  return out;
}

export function parseISP(html,source){
  const parser={'towernet-bundle':parseTowernetBundle,'extend-business':extendBusiness,'extend-pricing':extendPricing,
    flynet,xrealnet,comtech,'netonline-business':netonlineBusiness,cypking,joker,netonline:parseNetonline,haypem,surface,primenet,royalnet,goldsurf,enson:tables,analiz:tables,'isp-table':tables,services:parseServices};
  const rows=(parser[source.parser]||(()=>[]))(html,source);
  return [...new Map(rows.map(r=>[r.product_key||[r.source_slug,r.technology,r.name,r.duration_months,r.duration_days,r.bonus_months,r.bonus_days].join('|'),r])).values()];
}
export function socialLinks(html,url){
  const $=cheerio.load(html),out=[];
  $('a[href]').each((_,a)=>{
    try{const u=new URL($(a).attr('href'),url),host=u.hostname.replace(/^www\.|^m\./g,'');
      const platform=host==='facebook.com'?'facebook':host==='instagram.com'?'instagram':null;
      if(platform&&!/\/(?:sharer|share|login|dialog|ads|p\/?$)/i.test(u.pathname)&&u.pathname.length>1&&!out.some(x=>x.url===u.href))
        out.push({platform,url:u.href});
    }catch{}
  });return out.slice(0,12);
}
