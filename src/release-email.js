import {createHash} from 'node:crypto';

// Only the approved, recipient-free EML is admissible. It stays in the application
// database, not in source control. No destinations or headers are taken from it.
export const RELEASE_KEY='market-share-2026-q3';
const SOURCE_DIGEST='8161eb746d2806d1595055b353bdfffa6388517a19224a82cb16de75287bb4e3';
const subject='Markets Pulse’a yeni eklendi | Pazar Payı';
const site='https://www.marketspulse.cloud';
export function checkedSource(value){
  if(typeof value==='string' && value.length<=350000){
    const normalized=value.replaceAll('\r\n','\n');
    if(createHash('sha256').update(normalized).digest('hex')===SOURCE_DIGEST)return normalized;
  }
  throw Object.assign(new Error('Dosya, onaylanan Pazar Payı rehberiyle eşleşmiyor.'),{status:400});
}

// This is the single pinned MIME layout, not a parser for arbitrary user mail.
function readParts(value){
  const sections=checkedSource(value).split(/\n--[=0-9]+(?:--)?\n/);
  const body=i=>sections[i].slice(sections[i].indexOf('\n\n')+2).trimEnd();
  const utf8=i=>Buffer.from(body(i).replace(/=\n/g,'').replace(/=([A-F0-9]{2})/g,
    (_,hex)=>String.fromCharCode(parseInt(hex,16))),'latin1').toString('utf8');
  return {textContent:utf8(1),html:utf8(3),images:[4,5,6,7,8].map(i=>Buffer.from(body(i),'base64'))};
}

export function renderRelease(value,mediaId){
  const {textContent,html,images}=readParts(value);
  let htmlContent=html;
  images.forEach((image,i)=>{
    const url=mediaId ? site+'/report-media/releases/'+mediaId+'/'+(i+1)+'.png'
      : 'data:image/png;base64,'+image.toString('base64');
    htmlContent=htmlContent.replace('cid:ekran'+(i+1)+'@marketspulse.cloud',url);
  });
  if(htmlContent.includes('cid:') || !htmlContent.includes('YENİ EKLENENLER'))throw new Error('RELEASE_CONTENT_INVALID');
  return {subject,textContent,htmlContent};
}

// Mail clients have no application session. Only these five pre-reviewed
// illustrations made from public BTHK data are accessible by opaque URL.
export function registerReleaseImages(app,pool){
  app.get('/report-media/releases/:media/:index.png',async(req,res)=>{
    const {media,index}=req.params;
    if(!/^[a-f0-9]{48}$/.test(media)||!/^[1-5]$/.test(index))return res.status(404).end();
    try{
      const {rows}=await pool.query('SELECT source_eml FROM release_reports WHERE report_key=$1 AND media_id=$2',[RELEASE_KEY,media]);
      if(!rows.length)return res.status(404).end();
      const image=readParts(rows[0].source_eml).images[Number(index)-1];
      res.set({'Content-Type':'image/png','Cache-Control':'public, max-age=31536000, immutable',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'cross-origin'}).send(image);
    }catch{res.status(503).end()}
  });
}
