import {lifecellReady,readLifecellVariants} from './lifecell-catalog.js';

// Both ends use this allowlist. No job supplies a selector, a script or a
// navigation target beyond the exact page in this version of the registry.
export const fixedPage={slug:'lifecell-digital-home',revision:2,url:'https://www.lifecelldigital.com/paketler'};
export const detailPage={slug:'lifecell-digital-superbox',revision:3,url:'https://www.lifecelldigital.com/paketler/superbox-5g-evinde'};
export const infoUrl='https://www.lifecelldigital.com/superbox-nedir';
export const popularPage={slug:'kktcell-superbox',revision:3,url:'https://www.kktcell.com/superbox-nedir'};
export const CHROME_PAGES=Object.freeze([
  {...fixedPage,kind:'fixed'}, {...detailPage,kind:'detail'},
  {...detailPage,url:infoUrl,kind:'info'}, {...popularPage,kind:'popular'}
].map(p=>Object.freeze(p)));

// Return only public pricing fields from the individual cards. Never export
// the full page, user profile, application form, cookies or tracking parameters.
export function readPopularCards(){
  return [...document.querySelectorAll('a.c-home-superbox-pack')].map(card=>{
    const field=selector=>{
      const nodes=card.querySelectorAll(selector);
      if(nodes.length!==1)throw new Error('Eksik veya yinelenen Superbox alanı');
      return nodes[0].innerText.trim().replace(/\s+/g,' ');
    };
    const link=new URL(card.href);
    const ids=link.searchParams.getAll('priceId');
    if(link.origin!=='https://online.lifecelldigital.com'||link.username||link.password||
      ids.length!==1||!/^\d+$/.test(ids[0]))throw new Error('Geçersiz fiyat kimliği');
    return {id:ids[0],name:field('.c-h-pack-title'),benefits:field('.c-h-pack-benefits'),
      amount:field('.active-price > span'),unit:field('.active-price > sup')};
  });
}

export async function collectLifecellEvidence(page,context){
  if(context.info)return {accessible:true};
  await page.evaluate(async()=>{
    let y=0,max=Math.max(document.body.scrollHeight,document.documentElement.scrollHeight);
    while(y<max&&y<45000){y+=900;window.scrollTo(0,y);await new Promise(r=>setTimeout(r,80));max=Math.max(max,document.body.scrollHeight)}
    window.scrollTo(0,0);
  });
  await new Promise(resolve=>setTimeout(resolve,600));
  const {variants,examined}=await readLifecellVariants(page,context,context.detail);
  return {variants:variants.map(({heading,card_text,option_text})=>({heading,card_text,option_text})),examined};
}

export async function captureChromeEvidence(page,target){
  const spec=CHROME_PAGES.find(p=>p.url===target.url&&p.revision===target.revision&&p.slug===target.slug);
  if(!spec||page.url()!==spec.url)throw new Error('Kaynak adresi doğrulanamadı');
  let evidence;
  if(spec.kind==='popular'){
    await page.waitForSelector('a.c-home-superbox-pack .active-price',{timeout:15000});
    evidence={cards:await page.evaluate(readPopularCards)};
  }else{
    const context={info:spec.kind==='info',detail:spec.kind==='detail'};
    await page.waitForFunction(lifecellReady,{timeout:15000},context);
    evidence=await collectLifecellEvidence(page,context);
  }
  if(page.url()!==spec.url)throw new Error('Kaynak adresi değişti');
  return evidence;
}
