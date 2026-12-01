import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const origin='https://kzamora19.github.io';
const endpoint='https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-catalog';
async function request(fields){
 const q=new URLSearchParams(fields);
 for(let i=0;i<2;i++){
  let r;
  try{r=await fetch(endpoint+'?'+q,{headers:{Origin:origin},redirect:'error',signal:AbortSignal.timeout(18000)});}
  catch(e){if(i===1)throw e;continue;}
  if(i===0&&[502,503,504].includes(r.status)){await r.body?.cancel();continue;}
  assert.equal(r.headers.get('access-control-allow-origin'),origin);
  assert.ok(r.ok,'Catalog request failed: '+r.status);
  return r;
 }
 throw Error('Catalog unavailable');
}
const result=await (await request({mode:'photos',sku:'00063610',model:'TAC-BR10CSV/TA'})).json();
const rows=result.photos.filter(p=>p.sku==='00063610'&&p.match==='barcode');
assert.ok(rows.length,'No exact official TCL photo result');
const r=await request({mode:'image',url:rows[0].original});
const mime=r.headers.get('content-type').split(';')[0];
assert.match(mime,/^image\/(png|jpeg|webp)$/);
const b=Buffer.from(await r.arrayBuffer());assert.ok(b.length>0&&b.length<=20*1024*1024);
await mkdir('megapost-live-photo-artifacts',{recursive:true});
const src='data:'+mime+';base64,'+b.toString('base64');
const code=(await readFile('lib/ptg/megapost-editor.mjs','utf8')).replace(/export /g,'');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox']});
try{
 const page=await browser.newPage({viewport:{width:1200,height:720}});
 await page.setContent('<style>body{background:#10234e;color:white;font:16px Arial} .pair{display:flex;gap:20px} img{width:560px;max-height:620px;object-fit:contain}</style><div class="pair"><div>Original<br><img id="original"></div><div>Safe cutout<br><img id="cutout"></div></div>');
 await page.addScriptTag({content:code+'\nwindow.maskTools={photoWorkingSize,preserveWhiteCutout,smoothCutout};'});
 const report=await page.evaluate(async(src)=>{
  const i=document.getElementById('original');i.src=src;await i.decode();
  const [w,h]=window.maskTools.photoWorkingSize(i.naturalWidth,i.naturalHeight);
  const c=document.createElement('canvas');c.width=w;c.height=h;
  const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(i,0,0,w,h);
  const before=ctx.getImageData(0,0,w,h),masked=window.maskTools.preserveWhiteCutout(before.data,w,h,4);
  const after=window.maskTools.smoothCutout(masked,w,h);
  let opaque=0,clear=0,partial=0,changedInteriorRGB=0;
  for(let p=0;p<after.length;p+=4){
   if(after[p+3]===255){opaque++;if(before.data[p+3]===255&&(after[p]!==before.data[p]||after[p+1]!==before.data[p+1]||after[p+2]!==before.data[p+2]))changedInteriorRGB++;}
   else if(after[p+3]===0)clear++;else partial++;
  }
  before.data.set(after);ctx.putImageData(before,0,0);const cutout=document.getElementById('cutout');cutout.src=c.toDataURL('image/png');await cutout.decode();
  return {w,h,opaque,clear,partial,changedInteriorRGB,cutout:cutout.src};
 },src);
 await page.screenshot({path:'megapost-live-photo-artifacts/actual-TCL-before-after.png'});
 await writeFile('megapost-live-photo-artifacts/TCL-cutout.png',Buffer.from(report.cutout.split(',')[1],'base64'));
 await writeFile('megapost-live-photo-artifacts/original.'+(mime==='image/jpeg'?'jpg':mime.split('/')[1]),b);
 const {cutout,...stats}=report;console.log('Exact barcode 00063610',rows.length,'photo matches',stats);
 assert.ok(stats.opaque>stats.w*stats.h*.05,'Product is not preserved');
 assert.equal(stats.changedInteriorRGB,0,'Opaque product RGB changed');
 assert.ok(stats.clear>0,'No transparent background created; requires manual outline');
}finally{await browser.close();}
