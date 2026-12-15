// These functions run in the page. Only read card-local pricing and speed
// controls. The introduction has no price cards or direct catalogue link.
export function lifecellReady({info}){
  const text=document.body?.innerText||'';
  if(info){
    const headings=[...document.querySelectorAll('h1,h2,h3')].filter(el=>!el.closest('nav,footer,aside,[hidden]'));
    return headings.some(el=>/^Superbox(?: 5G)?$/i.test(el.innerText?.trim()))&&
      headings.some(el=>/Superbox Nasıl Çalışır|Neden Superbox|Superbox nedir/i.test(el.innerText));
  }
  if(/paket(?:ler| bilgileri) yükleniyor/i.test(text))return false;
  return /\d\s*(?:TL|₺)/i.test(text)&&
    (document.querySelector('button.speed-button')!==null||
      [...document.querySelectorAll('select option')].some(option=>/Mbps|Mbit|GB|Sınırsız|Limitsiz/i.test(option.textContent))||
      /\d+\s*(?:Mbps|Mbit|GB)\b/i.test(text)&&/\d+\s*Ay/i.test(text));
}

// Use the same boundaries for native selects, custom menus and static cards.
// Never use a whole page, accordion or FAQ as a price source.
export function readLifecellCards({detail,controlIndex}={}){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const text=el=>clean(el?.innerText);
  const hasTier=raw=>/\d+\s*(?:Mbps|Mbit|GB)\b/i.test(raw);
  const controls='button.speed-button, select';
  const cardSelector='.home-internet-card,[data-package-card],.package-card,.package-row,.tariff-card,article,tr,[role="row"],li,a[href*="/paketler/"],a[href*="priceId="]';
  const ignored='footer,nav,aside,details,[hidden],[aria-hidden="true"],.faq,.ant-collapse,.ant-dropdown,[role="menu"]';
  const pricing=raw=>/\d\s*(?:TL|₺)/i.test(raw)&&(/\d+\s*Ay/i.test(raw)||(!detail&&/^Peşin WiFi\b/i.test(raw)));
  const all=[...document.querySelectorAll(controls)];
  const detailHeading=detail&&[...document.querySelectorAll('h1,h2,h3')].some(h=>/^Superbox 5G Evinde$/i.test(text(h)));
  const read=(card,control)=>{
    if(!card||card.closest(ignored))return null;
    const raw=text(card);
    if(!raw||raw.length>1800||/Sıkça Sorulan|yükleniyor/i.test(raw)||card.querySelector('[aria-busy="true"],.ant-spin-spinning'))return null;
    const title=text(card.querySelector('h1,h2,h3,h4,h5,h6,.title,.card-title,.package-title,.c-h-pack-title'));
    const prefix=clean(raw.match(/^(.*?)\s+\d+(?:[.,]\d+)?\s*(?:Mbps|Mbit|GB)\b/i)?.[1]);
    let heading=title&&!/^\d|TL\b|Mbps/i.test(title)?title:prefix;
    if(detailHeading&&(!heading||/^(?:Hız|İndirme Hızı|Hız Seçimi)$/i.test(heading)))heading='Superbox 5G Evinde';
    if(!heading||heading.length>130||/\d\s*TL|Taahhüt/i.test(heading))return null;
    const native=control?.tagName==='SELECT';
    const selected=native?control.selectedOptions[0]?.textContent:control?.innerText;
    return {heading,card_text:raw,option_text:clean(selected),selected_value:native?control.value:null};
  };
  function dynamic(el){
    if(!el||el.closest(ignored))return null;
    for(let card=el.parentElement;card&&card!==document.body&&card!==document.documentElement;card=card.parentElement){
      if(card.querySelectorAll(controls).length!==1||text(card).length>1800)return null;
      if(pricing(text(card))||card.matches('.home-internet-card,[data-package-card],.package-card,article')){
        const row=read(card,el);
        if(row)return row;
        if(card.matches('.home-internet-card,[data-package-card],.package-card,article'))return null;
      }
    }
    return null;
  }
  if(controlIndex!=null)return dynamic(all[controlIndex]);
  const choices=[];
  for(const [index,el] of all.entries()){
    const header=el.closest('.home-internet-card')?.querySelector('.card-title');
    if(!detail&&/^Superbox\b/i.test(text(header)))continue;
    const native=el.tagName==='SELECT';
    const options=native?[...el.options].filter(o=>!o.disabled&&o.value!==''&&/Mbps|Mbit|\bGB\b|Sınırsız|Limitsiz/i.test(o.textContent))
      .map(o=>({value:o.value,text:clean(o.textContent)})):[];
    if(native&&!options.length)continue;
    const initial=dynamic(el);
    const expandable=!el.disabled&&el.matches('[aria-haspopup="menu"],[aria-haspopup="listbox"],[aria-expanded],.ant-dropdown-trigger');
    if(initial)choices.push({index,native,options,initial,expandable});
    else if(!el.closest(ignored)&&(detail&&hasTier(text(el))||el.closest('.home-internet-card')))throw new Error('Hız kartı okunamadı');
  }
  const cards=[];
  const candidates=[...document.querySelectorAll(cardSelector)].filter(el=>{
    if(el.closest(ignored)||el.querySelector(controls))return false;
    const raw=text(el);
    if(!hasTier(raw)){
      if(detail&&el.matches('tr,[role="row"],.package-row,.package-card,[data-package-card]')&&
        (pricing(raw)||/Superbox 5G Evinde/i.test(raw)))throw new Error('Superbox paket satırında hız eksik');
      return false;
    }
    if(detail&&el.matches('tr,[role="row"],.package-row,.package-card,[data-package-card],article')&&
      (detailHeading||/Superbox 5G Evinde/i.test(raw))&&!pricing(raw))throw new Error('Superbox paket satırında süre veya fiyat eksik');
    return pricing(raw);
  });
  for(const card of candidates){
    if(candidates.some(child=>child!==card&&card.contains(child)))continue;
    const row=read(card);
    if(row)cards.push(row);
    else if(detail)throw new Error('Superbox paket satırı doğrulanamadı');
  }
  return {choices,cards};
}

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function speedMenu(target){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const items=[...document.querySelectorAll('.ant-dropdown-menu-item,[role="menuitem"],.ant-dropdown [class*="menu-item"]')].filter(el=>{
    const r=el.getBoundingClientRect(),style=getComputedStyle(el);
    return r.width>4&&r.height>4&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity||1)>0;
  });
  if(target){
    const item=items.find(el=>clean(el.innerText)===target);
    if(!item)return false;
    item.click();return true;
  }
  return [...new Set(items.map(el=>clean(el.innerText)).filter(t=>/^\d+(?:[.,]\d+)?\s*(?:Mbps|Mbit|Mb|GB)\b|^(Sınırsız|Limitsiz)/i.test(t)))];
}
function chooseSpeed({index,value}){
  const el=document.querySelectorAll('button.speed-button, select')[index];
  if(!el)return false;
  if(value==null){el.click();return true}
  const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
  setter.call(el,value);
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
}

async function menuOptions(page,required){
  for(let i=0;i<10;i++){
    await pause(200);
    const items=await page.evaluate(speedMenu);
    if(items.length||!required)return items;
  }
  throw new Error('Lifecell hız menüsü yüklenmedi');
}
async function settledSelection(page,context,choice,option){
  const {index,initial,native}=choice;
  const speed=t=>t.match(/^(\d+(?:[.,]\d+)?\s*(?:Mbps|Mbit|Mb|GB)\b|Sınırsız|Limitsiz)/i)?.[0].replace(/\s/g,'').toLowerCase()||t;
  let previous;
  // Wait for both the selected control and the corresponding price to settle.
  // A spinner, an unchanged selection or a delayed price must not be an offer.
  for(let i=0;i<10;i++){
    await pause(250);
    const row=await page.evaluate(readLifecellCards,{...context,controlIndex:index});
    if(row&&row.heading===initial.heading&&/\d\s*(?:TL|₺)/i.test(row.card_text)&&
      (native?row.selected_value===option.value:speed(row.option_text)===speed(option.text))){
      if(previous===row.card_text&&i>=2)return row;
      previous=row.card_text;
    }else previous=null;
  }
  throw new Error('Lifecell kartı seçilen hızla eşleşmedi');
}

export async function readLifecellVariants(page,context,superbox){
  const {choices,cards}=await page.evaluate(readLifecellCards,context);
  const matches=row=>/\bSuperbox\b/i.test(row.heading)===superbox;
  const variants=cards.filter(matches);
  let examined=0;
  for(const choice of choices){
    const {initial,index,native,options,expandable}=choice;
    if(!matches(initial))continue;
    if(!native){
      variants.push(initial);
      if(!await page.evaluate(chooseSpeed,{index}))throw new Error('Lifecell hız menüsü bulunamadı');
      const items=await menuOptions(page,expandable);
      await page.keyboard.press('Escape').catch(()=>{});
      const speed=t=>t.replace(/\s+/g,'').replace(/İndirmeHızı$/i,'').toLowerCase();
      for(const text of items)if(speed(text)!==speed(initial.option_text))options.push({text});
    }
    for(const option of options){
      const clicked=await page.evaluate(chooseSpeed,{index,value:option.value});
      if(!clicked)throw new Error('Lifecell hız seçeneği bulunamadı');
      if(!native){
        await menuOptions(page,true);
        if(!await page.evaluate(speedMenu,option.text))throw new Error('Lifecell hız menüsü doğrulanamadı');
      }
      const row=await settledSelection(page,context,choice,option);
      variants.push(row);examined++;
    }
  }
  return {variants,examined};
}
