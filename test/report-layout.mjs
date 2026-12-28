// Offline print-layout gate. Produces real PDFs and page PNGs for visual review.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {compileFunction} from 'node:vm';
import puppeteer from 'puppeteer';
import {renderReportHtml,renderReportPdf} from '../src/report-render.js';
import {createReportLayoutFixtures,createDailyBriefLayoutFixtures} from './report-layout-fixture.js';
import {dailyBriefEmailHtml} from '../src/daily-brief-email.js';
import {REPORT_NAMES,REPORT_TZ} from '../src/report-data.js';
import {monthlyOverviewHtml} from '../src/monthly-report-content.js';
import {gsmChangeEmailHtml} from '../src/gsm-change-email.js';

const output='test-output/report-layout';
await mkdir(output,{recursive:true});
const executablePath=process.env.PUPPETEER_EXECUTABLE_PATH||['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser',puppeteer.executablePath()].find(existsSync);
if(!executablePath)throw new Error('A Chromium binary is required for the PDF layout check.');
const fixtures=await createReportLayoutFixtures(),results=[],emails=[];
// Compile only pure production formatters. Never import report-email's DB timers or transport.
const emailSource=await readFile(new URL('../src/report-email.js',import.meta.url),'utf8');
const emailHelpers=emailSource.split('\n').filter(line=>line.startsWith('function esc(')||line.startsWith('function localDate(')).join('\n');
const emailFormatters=emailSource.slice(emailSource.indexOf('function signed('),emailSource.indexOf('export async function sendReportEmail('));
const emailHtml=compileFunction(emailHelpers+'\n'+emailFormatters+'\nreturn emailHtml(type,ctx,attachments);',['type','ctx','attachments','REPORT_NAMES','REPORT_TZ','monthlyOverviewHtml','dailyBriefEmailHtml']);
const command=(name,args)=>{
  const result=spawnSync(name,args,{encoding:'utf8',maxBuffer:20*1024*1024});
  if(result.error||result.status!==0)throw new Error(`${name} failed: ${result.error?.message||result.stderr}`);
  return result.stdout;
};
// PDF artifacts are always produced. Poppler extends the gate when available.
const hasPoppler=['pdfinfo','pdftotext','pdftoppm'].every(name=>spawnSync(name,['-v'],{encoding:'utf8'}).status===0);
const browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
  for(const [name,ctx] of Object.entries(fixtures)){
    const page=await browser.newPage();await page.setViewport({width:688,height:1000,deviceScaleFactor:1});await page.emulateMediaType('print');
    const html=renderReportHtml(ctx);await writeFile(`${output}/${name}.html`,html);
    await page.setContent(html,{waitUntil:'load',timeout:60000});
    await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,image=>image.decode()))});
    const metrics=await page.evaluate(()=>({
      width:innerWidth,scroll:document.documentElement.scrollWidth,
      bodyFont:parseFloat(getComputedStyle(document.body).fontSize),
      tableFonts:Array.from(document.querySelectorAll('td,th')).map(el=>parseFloat(getComputedStyle(el).fontSize)),
      brokenImages:Array.from(document.images).filter(el=>!el.complete||!el.naturalWidth).length,
      oversizedCards:Array.from(document.querySelectorAll('.ad-report-card')).filter(el=>el.getBoundingClientRect().height>930).length,
      images:document.images.length,cards:document.querySelectorAll('.ad-report-card').length
    }));
    assert.ok(metrics.scroll<=metrics.width+1,name+' horizontal overflow');
    assert.ok(metrics.bodyFont>=14,name+' body smaller than 10.5pt');
    assert.ok(metrics.tableFonts.every(size=>size>=12),name+' table smaller than 9pt');
    assert.equal(metrics.brokenImages,0,name+' missing images');
    assert.equal(metrics.oversizedCards,0,name+' ad card exceeds printable page');
    if(name!=='empty'){assert.ok(metrics.cards>=4,name+' missing ad cards');assert.ok(metrics.images>=4,name+' missing embedded creative images')}
    await page.screenshot({path:`${output}/${name}-flow.png`,fullPage:true});
    await page.close();
    const {buffer}=await renderReportPdf(ctx,{executablePath});
    const path=`${output}/${name}.pdf`;await writeFile(path,buffer);
    let pages=null;
    if(hasPoppler){
      const info=command('pdfinfo',[path]);pages=Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
      assert.ok(pages>=1&&pages<=35,name+' unexpected page count: '+pages);
      command('pdftotext',['-layout',path,`${output}/${name}.txt`]);
      const text=await readFile(`${output}/${name}.txt`,'utf8'),pageTexts=text.split('\f').filter(part=>part.trim());
      if(name==='daily'){
        const normalized=text.replace(/\s+/g,' ');
        assert.match(normalized,/Bazı kaynaklarda güncel kontrol eksik/);
        assert.match(normalized,/Bulgular yalnızca doğrulanan kaynakları kapsıyor/);
      }
      assert.equal(pageTexts.length,pages,name+' blank pages or extraction mismatch');
      for(let i=0;i<pageTexts.length;i++){
        const body=pageTexts[i].replace(/Markets Pulse by Turkcell/g,'').replace(/Sayfa\s+\d+\s*\/\s*\d+/g,'').trim();
        assert.ok(body.length>45,`${name} near-empty page ${i+1}`);
        assert.match(pageTexts[i],new RegExp(`Sayfa\\s+${i+1}\\s*\\/\\s*${pages}`),`${name} page footer ${i+1}`);
      }
      // Every page, not just the cover: PNGs are the reviewable CI artifact.
      command('pdftoppm',['-png','-r','90',path,`${output}/${name}-page`]);
    }
    results.push({name,pages,bytes:buffer.length,...metrics});
    console.log('REPORT_LAYOUT '+JSON.stringify(results.at(-1)));
  }
  const dailyFixtures=createDailyBriefLayoutFixtures(fixtures.daily);
  for(const name of ['daily','daily-quiet','daily-limited','daily-restored','monthly','home','fwa']){
    const ctx=dailyFixtures[name]||fixtures[name],isDaily=ctx.type==='daily',html=emailHtml(ctx.type,ctx,[{filename:`markets-pulse-${name}.pdf`}],REPORT_NAMES,REPORT_TZ,monthlyOverviewHtml,dailyBriefEmailHtml);
    await writeFile(`${output}/email-${name}.html`,html);
    for(const width of [700,390]){
      const page=await browser.newPage();await page.emulateMediaType('screen');
      // Public report-media URLs are mapped to synthetic JPEGs; this gate never
      // contacts production or fetches real advertising assets.
      const unexpectedRequests=[];
      await page.setRequestInterception(true);
      page.on('request',request=>{
        const url=request.url(),digest=url.match(/^https:\/\/www\.marketspulse\.cloud\/report-media\/([a-f0-9]{64})\.jpg$/)?.[1];
        if(digest&&ctx.fixture_report_images?.[digest])return request.respond({status:200,contentType:'image/jpeg',body:ctx.fixture_report_images[digest]});
        if(/^(data:|about:)/.test(url))return request.continue();
        unexpectedRequests.push(url);return request.abort();
      });
      await page.setViewport({width,height:1000,deviceScaleFactor:1});await page.setContent(html,{waitUntil:'load',timeout:60000});
      await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images,image=>image.decode()))});
      const metrics=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,images:document.images.length,
        brokenImages:Array.from(document.images).filter(el=>!el.complete||!el.naturalWidth).length,
        mode:document.querySelector('.ad-report')?.dataset.reportMode,
        bodyFont:parseFloat(getComputedStyle(document.body).fontSize),
        textMinFont:Math.min(...Array.from(document.body.querySelectorAll('*')).filter(el=>Array.from(el.childNodes).some(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim())&&el.getBoundingClientRect().height>0).map(el=>parseFloat(getComputedStyle(el).fontSize))),
        highlights:document.querySelectorAll('.brief-highlight').length,adCards:document.querySelectorAll('.brief-ad').length,
        changes:document.querySelectorAll('.brief-change-table').length,comparisons:document.querySelectorAll('.brief-comparison').length,
        deltas:document.querySelectorAll('.brief-delta').length,observation:!!document.querySelector('.brief-observation-note'),
        quiet:!!document.querySelector('.brief-quiet'),coverage:!!document.querySelector('.brief-coverage'),
        text:document.body.textContent,htmlBytes:new TextEncoder().encode(document.documentElement.outerHTML).length,
        clippedImages:Array.from(document.images).filter(el=>{const box=el.getBoundingClientRect();return box.x<0||box.right>innerWidth+1}).length
      }));
      await page.screenshot({path:`${output}/email-${name}-${width}.png`,fullPage:true});
      assert.ok(metrics.scroll<=width+1,`email ${name} horizontal overflow ${width}: ${metrics.scroll}`);
      assert.equal(metrics.brokenImages,0,`email ${name} missing images ${width}`);
      assert.equal(metrics.clippedImages,0,`email ${name} image outside viewport ${width}`);
      assert.deepEqual(unexpectedRequests,[],`email ${name} tried external network ${width}`);
      if(isDaily){
        assert.ok(metrics.bodyFont>=14,`email ${name} body text below 14px ${width}`);
        assert.ok(metrics.textMinFont>=14,`email ${name} visible text below 14px ${width}`);
        assert.ok(metrics.highlights<=3,`email ${name} has more than three priorities`);
        assert.ok(metrics.adCards<=3&&metrics.images<=3,`email ${name} has more than three ads`);
        assert.equal(metrics.coverage,name!=='daily-limited',`email ${name} should only confirm complete checks`);
        assert.doesNotMatch(metrics.text,/kaynaklarda güncel kontrol eksik|sonucuna varılamaz|kontrol tamamlanamadı|Güncel görünüm henüz doğrulanamadı/i);
        assert.doesNotMatch(metrics.text,/AI sonucu beklenen|Bulut taraması|analiz kuyruğu|Reklam sağlayıcısı|Görsel analiz bağlantısı|PostgreSQL|VERİ YETERSİZ/i,`email ${name} technical clutter`);
        if(name==='daily'){
          assert.ok(metrics.highlights>0,`email ${name} missing priorities`);
          assert.ok(metrics.adCards>0&&metrics.images>0,`email ${name} missing creative radar`);
          assert.ok(metrics.changes>0,`email ${name} missing before/after`);
          assert.ok(metrics.comparisons>0,`email ${name} missing comparable counter-offer`);
          assert.equal(metrics.deltas,3,`email ${name} missing verified numeric summaries`);
        }else{
          assert.equal(metrics.highlights,0,`email ${name} repeats older priorities`);
          assert.equal(metrics.adCards,0,`email ${name} fabricates ad updates`);
          assert.equal(metrics.images,0,`email ${name} fabricates creative images`);
          if(name==='daily-quiet')assert.ok(metrics.quiet,`email ${name} missing verified quiet message`);
          else assert.equal(metrics.quiet,false,`email ${name} must not imply all checks are complete`);
          if(name==='daily-restored')assert.ok(metrics.observation,`email ${name} missing reappearance explanation`);
        }
      }else{
        assert.ok(metrics.images>=5,`email ${name} missing illustrated ad cards ${width}`);
        assert.equal(metrics.mode,'email',`email ${name} must render email ad markup`);
      }
      const {text,...reviewMetrics}=metrics;
      emails.push({name,...reviewMetrics});console.log('EMAIL_LAYOUT '+JSON.stringify(emails.at(-1)));
      await page.close();
    }
  }
  const gsmRows=[
    {id:1,source_id:1,product_id:1,source_name:'Faturalı',product_name:'Red 20 GB',detected_at:'2030-07-02T08:03:00Z',change_type:'field_changed',field_name:'Fiyat',old_value:'599',new_value:'699',severity:'critical'},
    {id:2,source_id:1,product_id:1,source_name:'Faturalı',product_name:'Red 20 GB',detected_at:'2030-07-02T08:03:00Z',change_type:'field_changed',field_name:'Ek Fayda / Koşul',old_value:'["Eski fayda"]',new_value:'["Sosyal medya ve video uygulamalarında geçerli uzun kampanya faydası"]',severity:'medium'},
    {id:3,source_id:2,product_id:2,source_name:'Faturasız',product_name:'Yeni 50 GB',detected_at:'2030-07-02T08:04:00Z',change_type:'added',new_value:'Yeni 50 GB',severity:'critical'}
  ],gsmHtml=gsmChangeEmailHtml(gsmRows);
  await writeFile(`${output}/email-gsm-change.html`,gsmHtml);
  for(const width of [700,390,375]){
    const page=await browser.newPage();await page.emulateMediaType('screen');await page.setViewport({width,height:1000,deviceScaleFactor:1});
    const unexpectedRequests=[];await page.setRequestInterception(true);page.on('request',request=>{const url=request.url();if(/^(data:|about:)/.test(url))return request.continue();unexpectedRequests.push(url);return request.abort()});
    await page.setContent(gsmHtml,{waitUntil:'load',timeout:60000});
    const metrics=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,rows:document.querySelectorAll('.gsm-change-row').length,images:document.images.length,
      tableRight:document.querySelector('.gsm-table').getBoundingClientRect().right,ctaHeight:document.querySelector('a').getBoundingClientRect().height,
      textMinFont:Math.min(...Array.from(document.body.querySelectorAll('*')).filter(el=>Array.from(el.childNodes).some(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim())&&el.getBoundingClientRect().height>0).map(el=>parseFloat(getComputedStyle(el).fontSize))),
      mobileLabels:Array.from(document.querySelectorAll('.gsm-mobile-label')).filter(el=>el.getBoundingClientRect().height>0).length,
      headingVisible:document.querySelector('.gsm-table thead').getBoundingClientRect().height>0,text:document.body.textContent}));
    await page.screenshot({path:`${output}/email-gsm-change-${width}.png`,fullPage:true});
    assert.ok(metrics.scroll<=width+1,`GSM email horizontal overflow ${width}: ${metrics.scroll}`);
    assert.ok(metrics.tableRight<=width+1,`GSM email table clipped ${width}`);
    assert.equal(metrics.rows,3);assert.equal(metrics.images,0);assert.ok(metrics.textMinFont>=12,`GSM email text below 12px ${width}`);assert.ok(metrics.ctaHeight>=40,`GSM email CTA too small ${width}`);
    assert.equal(metrics.headingVisible,width>520);assert.equal(metrics.mobileLabels,width<=520?12:0);assert.match(metrics.text,/599 TL.*699 TL/s);assert.deepEqual(unexpectedRequests,[]);
    const {text,...reviewMetrics}=metrics;emails.push({name:'gsm-change',...reviewMetrics});console.log('EMAIL_LAYOUT '+JSON.stringify(emails.at(-1)));await page.close();
  }
}finally{await browser.close()}
await writeFile(`${output}/metrics.json`,JSON.stringify({poppler:hasPoppler,reports:results,emails},null,2));
