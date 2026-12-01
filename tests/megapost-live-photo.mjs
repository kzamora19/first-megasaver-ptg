import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const origin='https://kzamora19.github.io';
const endpoint='https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-catalog';
async function request(fields){
 const q=new URLSearchParams(fields);
 for(let i=0;i<2;i++){
  let r;try{r=await fetch(endpoint+'?'+q,{headers:{Origin:origin},redirect:'error',signal:AbortSignal.timeout(18000)});}
  catch(e){if(i===1)throw e;continue;}
  if(i===0&&[502,503,504].includes(r.status)){await r.body?.cancel();continue;}
  assert.equal(r.headers.get('access-control-allow-origin'),origin);assert.ok(r.ok,'Catalog request failed: '+r.status);return r;
 }
 throw Error('Catalog unavailable');
}
const result=await(await request({mode:'photos',sku:'00063610',model:'TAC-BR10CSV/TA'})).json();
const rows=result.photos.filter(p=>p.sku==='00063610'&&p.match==='barcode');
assert.ok(rows.length,'No exact official TCL photo result');
await mkdir('megapost-live-photo-artifacts',{recursive:true});
const code=(await readFile('lib/ptg/megapost-editor.mjs','utf8')).replace(/export /g,'');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox']});
const reports=[];
try{
 const page=await browser.newPage({viewport:{width:1200,height:720}});
 await page.setContent('<style>body{background:#10234e;color:white;font:16px Arial}.pair{display:flex;gap:20px}img{width:560px;max-height:620px;object-fit:contain}</style><div class="pair"><div>Original<br><img id="original"></div><div>Safe cutout<br><img id="cutout"></div></div>');
 await page.addScriptTag({content:code+'\nwindow.maskTools={photoWorkingSize,prepareProductCutout,cutoutStatus,enhanceProductPixels,autoPhotoAdjustments};'});
 for(let index=0;index<rows.length;index++){
  const r=await request({mode:'image',url:rows[index].original}),mime=r.headers.get('content-type').split(';')[0];
  assert.match(mime,/^image\/(png|jpeg|webp)$/);
  const b=Buffer.from(await r.arrayBuffer());assert.ok(b.length>0&&b.length<=20*1024*1024);
  const src='data:'+mime+';base64,'+b.toString('base64');
  for(const matte of index===0?['native','white','gradient']:['native']){
   const report=await page.evaluate(async({src,matte})=>{
    const i=document.getElementById('original');i.src=src;await i.decode();
    const [w,h]=window.maskTools.photoWorkingSize(i.naturalWidth,i.naturalHeight);
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const ctx=c.getContext('2d',{willReadFrequently:true});
    if(matte==='white'){ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);}
    else if(matte==='gradient'){const g=ctx.createLinearGradient(0,0,w,h);g.addColorStop(0,'#eeeeee');g.addColorStop(1,'#ffffff');ctx.fillStyle=g;ctx.fillRect(0,0,w,h);}
    ctx.drawImage(i,0,0,w,h);
    const before=ctx.getImageData(0,0,w,h),after=window.maskTools.prepareProductCutout(before.data,w,h,8,true);
    let opaque=0,clear=0,partial=0,changedInteriorRGB=0,sourceClear=0,sourceAlphaChanged=0;
    for(let p=0;p<after.length;p+=4){
     if(before.data[p+3]===0)sourceClear++;
     if(before.data[p+3]!==after[p+3])sourceAlphaChanged++;
     if(after[p+3]===255){opaque++;if(before.data[p+3]===255&&(after[p]!==before.data[p]||after[p+1]!==before.data[p+1]||after[p+2]!==before.data[p+2]))changedInteriorRGB++;}
     else if(after[p+3]===0)clear++;else partial++;
    }
    if(matte!=='native'){i.src=c.toDataURL('image/png');await i.decode();}
    before.data.set(after);ctx.putImageData(before,0,0);const cutout=document.getElementById('cutout');cutout.src=c.toDataURL('image/png');await cutout.decode();
    return {w,h,opaque,clear,partial,sourceClear,sourceAlphaChanged,changedInteriorRGB,status:window.maskTools.cutoutStatus(after,w,h),cutout:cutout.src};
   },{src,matte});
   const {cutout,...stats}=report;const prefix=String(index+1).padStart(2,'0')+'-'+matte;
   await page.screenshot({path:'megapost-live-photo-artifacts/'+prefix+'-comparison.png'});
   await writeFile('megapost-live-photo-artifacts/'+prefix+'-cutout.png',Buffer.from(cutout.split(',')[1],'base64'));
   reports.push({index:index+1,matte,...stats});
   assert.ok(stats.opaque>stats.w*stats.h*.005,'Product is not preserved');
   assert.equal(stats.changedInteriorRGB,0,'Opaque product RGB changed');
   if(matte==='native'&&stats.sourceClear>=stats.w*stats.h*.01)assert.equal(stats.sourceAlphaChanged,0,'Existing transparent artwork modified');
   if(stats.status==='clean')assert.ok(stats.clear>=stats.w*stats.h*.015);
  }
 }
 // The model from the reported blurry artwork, not a generic substitute.
 const lg=await(await request({mode:'photos',sku:'00063471',model:'HSN09ISA'})).json();
 const exact=lg.photos.filter(p=>p.sku==='00063471'&&p.match==='barcode');
 if(!exact.length)console.log('LG HSN09ISA exact source unavailable; cannot verify this catalog photo.');
 else{
  const res=await request({mode:'image',url:exact[0].original});
  const mime=res.headers.get('content-type').split(';')[0];assert.match(mime,/^image\/(png|jpeg|webp)$/);
  const bytes=Buffer.from(await res.arrayBuffer());assert.ok(bytes.length&&bytes.length<=20*1024*1024);
  const lgReport=await page.evaluate(async(src)=>{
   const im=new Image();im.src=src;await im.decode();
   const [w,h]=window.maskTools.photoWorkingSize(im.naturalWidth,im.naturalHeight);
   const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d',{willReadFrequently:true});
   ctx.drawImage(im,0,0,w,h);const pixels=ctx.getImageData(0,0,w,h);
   const base=window.maskTools.prepareProductCutout(pixels.data,w,h,8,true);
   const adjusted=window.maskTools.enhanceProductPixels(base,w,h,window.maskTools.autoPhotoAdjustments);
   let rgbChanged=0,alphaChanged=0,left=w,right=-1,top=h,bottom=-1;
   for(let i=0;i<w*h;i++){const p=i*4,x=i%w,y=Math.floor(i/w);if(base[p+3]>12){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}if(base[p+3]!==adjusted[p+3])alphaChanged++;if(base[p]!==adjusted[p]||base[p+1]!==adjusted[p+1]||base[p+2]!==adjusted[p+2])rgbChanged++;}
   pixels.data.set(base);ctx.putImageData(pixels,0,0);const before=c.toDataURL('image/png');
   pixels.data.set(adjusted);ctx.putImageData(pixels,0,0);const after=c.toDataURL('image/png');
   document.querySelector('.pair').innerHTML='<div>Original cutout<br><img id="original"></div><div>Auto Enhance<br><img id="cutout"></div>';
   const a=document.getElementById('original'),b=document.getElementById('cutout');a.src=before;b.src=after;await Promise.all([a.decode(),b.decode()]);
   return {w,h,visibleWidth:right-left+1,visibleHeight:bottom-top+1,rgbChanged,alphaChanged};
  },'data:'+mime+';base64,'+bytes.toString('base64'));
  console.log('LG HSN09ISA barcode 00063471:',JSON.stringify(lgReport));
  assert.ok(lgReport.rgbChanged>0,'Real LG source has no enhancement effect');assert.equal(lgReport.alphaChanged,0,'Enhancement changes cutout alpha');
  await page.screenshot({path:'megapost-live-photo-artifacts/LG-HSN09ISA-enhancement.png'});
  await writeFile('megapost-live-photo-artifacts/LG-HSN09ISA-report.json',JSON.stringify(lgReport,null,2));
 }
 await writeFile('megapost-live-photo-artifacts/report.json',JSON.stringify(reports,null,2));
 console.log('Exact barcode 00063610',rows.length,'photo matches',JSON.stringify(reports));
}finally{await browser.close();}
