"use client";
import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {invokePtgAuth,type EdgeAuthResponse,getPtgAppSessionId} from "@/lib/ptg/auth-client";
import {invokePtgData} from "@/lib/ptg/edge-api";
import {withBasePath} from "@/lib/base-path";
import {megaPostPhotoLibraryEnabled,resolveMegaPostPhotos,getMegaPostPhoto,type SharedPhotoResult} from "@/lib/ptg/megapost-photo-library";
import {philippineToday} from "@/lib/ptg/price-validation.mjs";
import {templates,layouts,validApproval,sameApproval,safeFileName,storeZip,type ArtworkOffer} from "@/lib/ptg/megapost-artwork.mjs";
type Account=NonNullable<EdgeAuthResponse["account"]>;
type Template=keyof typeof templates;
type Layout=keyof typeof layouts;
type Draft={id:string;offer:ArtworkOffer;branch:string;branchName:string;contact:string;photo:string;template:Template;layout:Layout;caption:string;terms:string;freebie:string};
const enabled=process.env.NEXT_PUBLIC_PTG_ENABLE_MEGAPOST_STUDIO==="true";
const money=new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP",minimumFractionDigits:2});
const allowed=(a:Account|undefined)=>!!a&&!a.mustChangePassword&&(a.role==="SYSTEM_ADMIN"||a.role==="BRANCH_ADMIN"||(a.role==="BRANCH_USER"&&a.legacyRole.trim().toUpperCase()==="TEAM LEADER"));
const date=(s:string)=>{const d=new Date(s+"T00:00:00Z");return Number.isFinite(d.getTime())?d.toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"}):"Verify period";};
const period=(o:ArtworkOffer)=>date(o.valid_from)+" to "+date(o.valid_to);
function image(src:string):Promise<HTMLImageElement>{
 return new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error("Artwork image could not be loaded."));i.src=src;});
}
function fit(ctx:CanvasRenderingContext2D,img:HTMLImageElement,x:number,y:number,w:number,h:number){
 if(!img.naturalWidth||!img.naturalHeight)throw Error("Invalid image dimensions.");
 const factor=Math.min(w/img.naturalWidth,h/img.naturalHeight),iw=img.naturalWidth*factor,ih=img.naturalHeight*factor;
 ctx.drawImage(img,x+(w-iw)/2,y+(h-ih)/2,iw,ih);
}
// Measure actual glyph widths; reject overflowing content instead of clipping public terms.
function text(ctx:CanvasRenderingContext2D,value:string,x:number,y:number,width:number,height:number,size:number,color:string,weight=700){
 let result:string[]=[];let fs=size;
 for(;fs>=18;fs-=2){
  ctx.font=weight+" "+fs+"px Arial, sans-serif";const words=value.trim().split(/\s+/),lines:string[]=[];let line="";
  for(const word of words){
   if(ctx.measureText(word).width>width){if(line){lines.push(line);line="";}let piece="";for(const ch of word){if(piece&&ctx.measureText(piece+ch).width>width){lines.push(piece);piece=ch;}else piece+=ch;}line=piece;continue;}
   const candidate=line?line+" "+word:word;
   if(line&&ctx.measureText(candidate).width>width){lines.push(line);line=word;}else line=candidate;
  }
  if(line)lines.push(line);result=lines;
  if(lines.length*fs*1.18<=height)break;
 }
 if(fs<18)throw Error("Artwork text is too long; shorten it before export.");
 ctx.textBaseline="top";ctx.textAlign="center";ctx.fillStyle=color;
 result.forEach((line,i)=>ctx.fillText(line,x+width/2,y+i*fs*1.18));
}
async function render(d:Draft){
 const [w,h]=layouts[d.layout],t=templates[d.template];const c=document.createElement("canvas");c.width=w;c.height=h;
 const ctx=c.getContext("2d");if(!ctx)throw Error("Canvas is unavailable.");
 const [photo,logo]=await Promise.all([image(d.photo),image(withBasePath("/icons/r6/FirstMegasaverHeader.png"))]);
 ctx.fillStyle=t.background;ctx.fillRect(0,0,w,h);
 ctx.fillStyle="#ffffff";ctx.fillRect(0,0,w,112);fit(ctx,logo,38,10,w-76,92);
 text(ctx,d.offer.campaign||t.headline,50,135,w-100,112,64,t.accent);
 const photoY=255,photoH=Math.floor(h*.42);
 ctx.fillStyle="#ffffff";ctx.fillRect(48,photoY,w-96,photoH);fit(ctx,photo,78,photoY+22,w-156,photoH-44);
 const infoY=photoY+photoH+20,remaining=h-infoY;
 text(ctx,d.offer.description,52,infoY,w-104,Math.floor(remaining*.22),42,"#ffffff");
 const priceY=infoY+Math.floor(remaining*.24),priceH=Math.floor(remaining*.25);
 ctx.fillStyle=t.accent;ctx.fillRect(48,priceY,w-96,priceH);
 text(ctx,money.format(d.offer.advertised_price!),60,priceY+8,w-120,priceH-16,78,t.ink);
 const footerY=priceY+priceH+10,footerH=h-footerY-12;
 text(ctx,[d.freebie?d.freebie:"",period(d.offer),d.branchName,d.contact,d.terms].filter(Boolean).join("  •  "),52,footerY,w-104,footerH,32,"#ffffff",500);
 return c;
}
function encode(canvas:HTMLCanvasElement,format:"png"|"jpg"){
 return new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("Image encoding failed.")),format==="jpg"?"image/jpeg":"image/png",0.94));
}
function download(blob:Blob,name:string){const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function MegaPostStudio(){
 const [account,setAccount]=useState<Account>(),[checking,setChecking]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [branch,setBranch]=useState(""),[barcode,setBarcode]=useState(""),[offers,setOffers]=useState<ArtworkOffer[]>([]);
 const [selected,setSelected]=useState(""),[contact,setContact]=useState(""),[branchName,setBranchName]=useState("");
 const [template,setTemplate]=useState<Template>("payday"),[layout,setLayout]=useState<Layout>("square"),[photo,setPhoto]=useState(""),[freebie,setFreebie]=useState(""),[terms,setTerms]=useState("Subject to product availability and applicable promotion terms.");
 const [confirmed,setConfirmed]=useState(false),[queue,setQueue]=useState<Draft[]>([]),[preview,setPreview]=useState(""),[previewCaption,setPreviewCaption]=useState(""),[format,setFormat]=useState<"png"|"jpg">("png");
 const lock=useRef(false),session=useRef("");
 const [library,setLibrary]=useState<SharedPhotoResult>(),[librarySelection,setLibrarySelection]=useState("");
 const [libraryConfirmed,setLibraryConfirmed]=useState(false);
 function resetLibrary(){setLibrary(undefined);setLibrarySelection("");setLibraryConfirmed(false);}
 useEffect(()=>{
  if(!enabled){setChecking(false);return;}let active=true;session.current=getPtgAppSessionId();
  void invokePtgAuth("session").then(r=>{if(active&&allowed(r.account)){setAccount(r.account);setBranch(r.account?.branchCode??"");setBranchName(r.account?.branchName??"");}else if(active)setMessage("Studio access requires an active Team Leader or higher account.");}).catch(()=>{if(active)setMessage("Sign in to PTG to open MegaPost.");}).finally(()=>{if(active)setChecking(false);});
  return()=>{active=false;};
 },[]);
 const offer=offers.find(o=>o.offer_id===selected);
 const invalidate=()=>{setConfirmed(false);setPreview("");setPreviewCaption("");};
 const checkAccount=async()=>{const response=await invokePtgAuth("session");if(!allowed(response.account)||session.current!==getPtgAppSessionId())throw Error("Studio authorization changed. Reopen the workspace.");};
 async function candidates(code:string,branchCode:string){
  const data=await invokePtgData("ptg-products",{action:"megapost-candidates",barcode:code,branchCode},AbortSignal.timeout(20000));
  if(!Array.isArray(data.offers)||data.preview!==true||data.branchCode!==branchCode)throw Error("Registry branch or approval could not be verified.");
  return data.offers as ArtworkOffer[];
 }
 async function task(fn:()=>Promise<void>){
  if(lock.current)return;lock.current=true;setBusy(true);setMessage("");
  try{await checkAccount();await fn();}catch(e){setMessage(e instanceof Error?e.message:"MegaPost operation failed.");}finally{lock.current=false;setBusy(false);}
 }
 async function lookup(){if(!barcode.trim()||!branch.trim())return;await task(async()=>{setOffers([]);setSelected("");setPhoto("");resetLibrary();invalidate();const rows=await candidates(barcode.trim(),branch.trim());setOffers(rows);setMessage(rows.length?"Choose an active source with current advertising authorization.":"No active offer matches this exact barcode and branch.");});}
 async function upload(file:File|undefined){
  invalidate();setPhoto("");if(!file)return;
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>10*1024*1024){setMessage("Choose PNG, JPEG or WebP up to 10 MB.");return;}
  try{const src=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error("Photo could not be read."));reader.readAsDataURL(file);});const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");setPhoto(src);}catch(e){setMessage(e instanceof Error?e.message:"Invalid photo.");}
 }
 async function searchLibrary(){
  if(!offer||!megaPostPhotoLibraryEnabled)return;
  await task(async()=>{resetLibrary();invalidate();const rows=await resolveMegaPostPhotos({barcode:offer.barcode,description:offer.description});setLibrary(rows);setMessage(rows.photos.length?"Review the library match before selecting the photo.":"No shared photo found. Upload a product image manually.");});
 }
 async function chooseLibraryPhoto(){
  if(!offer||!libraryConfirmed||!library?.photos.some(p=>p.id===librarySelection))return;
  await task(async()=>{invalidate();const src=await getMegaPostPhoto(librarySelection);const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");setPhoto(src);setMessage("Shared product photo selected. Confirm the artwork and source terms before export.");});
 }
 function buildDraft():Draft{
  if(!offer||!validApproval(offer,philippineToday())||!confirmed||!photo||!branchName.trim()||!terms.trim())throw Error("An active approved offer, photo, branch name, terms and confirmation are required.");
  const caption=[offer.campaign||templates[template].headline,offer.description,money.format(offer.advertised_price!),freebie.trim(),period(offer),branchName.trim(),contact.trim(),terms.trim()].filter(Boolean).join("\n\n");
  return {id:crypto.randomUUID(),offer:{...offer},branch:branch.trim(),branchName:branchName.trim(),contact:contact.trim(),photo,template,layout,caption,terms:terms.trim(),freebie:freebie.trim()};
 }
 async function verify(d:Draft){const rows=await candidates(d.offer.barcode,d.branch);if(!sameApproval(d.offer,rows.find(o=>o.offer_id===d.offer.offer_id),philippineToday()))throw Error("Approval or price changed for "+d.offer.barcode+". Reopen the promotion and review it again.");}
 async function previewDraft(add:boolean){await task(async()=>{const d=buildDraft();if(add&&queue.length>=20)throw Error("Queue limit is 20 advertisements.");await verify(d);const c=await render(d);setPreview(c.toDataURL("image/png"));setPreviewCaption(d.caption);if(add)setQueue(q=>[...q,d]);});}
 async function exportItems(items:Draft[],zip:boolean){
  if(!items.length)return;
  await task(async()=>{
   const files:{name:string;bytes:Uint8Array<ArrayBuffer>}[]=[];
   for(const [i,d] of items.entries()){await verify(d);const c=await render(d);const b=await encode(c,format),name=String(i+1).padStart(2,"0")+"-"+safeFileName(d.offer.barcode)+"."+format;
    if(!zip){download(b,name);setMessage("Image exported. Source and approval were verified.");return;}
    files.push({name,bytes:new Uint8Array(await b.arrayBuffer())},{name:name+".txt",bytes:new TextEncoder().encode(d.caption)});
   }
   // Verify every approval again before releasing a batch, which can take longer than one render.
   for(const d of items)await verify(d);
   download(storeZip(files),"MegaPost-Advertisements.zip");setMessage("ZIP exported with approved advertisements and captions.");
  });
 }
 if(!enabled)return <main className="shell"><section className="panel"><h1>MegaPost Studio</h1><p>This development module is not enabled.</p><Link href="/studios/">Back to Creative Studios</Link></section></main>;
 if(checking)return <main className="shell"><p role="status">Checking Studio authorization…</p></main>;
 if(!account)return <main className="shell"><section className="panel"><p role="alert">{message}</p><Link href="/login/">Return to PTG login</Link></section></main>;
 const eligible=!!offer&&validApproval(offer,philippineToday());
 return <main className="shell">
  <section className="hero"><h1>MegaPost Studio</h1><p>Template-driven product advertisements using independently authorized central promotion amounts. No automatic publication.</p><Link href="/studios/">Back to Creative Studios</Link></section>
  {message&&<p role="status">{message}</p>}
  <section className="panel install-panel"><h2>1. Select active promotion</h2>
   <label>Branch code <input value={branch} disabled={busy||!!account.branchCode} onChange={e=>{setBranch(e.target.value);setOffers([]);setSelected("");setPhoto("");invalidate();}}/></label>
   <label>Exact product barcode <input value={barcode} disabled={busy} onChange={e=>{setBarcode(e.target.value);setOffers([]);setSelected("");setPhoto("");invalidate();}}/></label>
   <button className="admin-button" disabled={busy||!barcode.trim()||!branch.trim()} onClick={()=>void lookup()}>Find active offers</button>
   {offers.map(o=><label key={o.offer_id}><input type="radio" name="offer" checked={selected===o.offer_id} disabled={busy||!validApproval(o,philippineToday())} onChange={()=>{setSelected(o.offer_id);setPhoto("");resetLibrary();invalidate();}}/><strong>{o.description}</strong> · {o.campaign||"Promotion"} · {period(o)}<small> · {o.source_file}, page {o.source_page} · {validApproval(o,philippineToday())?money.format(o.advertised_price!):"Advertising authorization required"}</small></label>)}
  </section>
  {eligible&&offer&&<section className="panel install-panel"><h2>2. Artwork and caption</h2><p>Authorized advertising amount: <strong>{money.format(offer.advertised_price!)}</strong>. Tag This and cash are not used as fallbacks.</p>
   <fieldset disabled={busy}>
    <label>Campaign template <select value={template} onChange={e=>{setTemplate(e.target.value as Template);invalidate();}}>{Object.entries(templates).map(([key,t])=><option key={key} value={key}>{t.label}</option>)}</select></label>
    <label>Layout <select value={layout} onChange={e=>{setLayout(e.target.value as Layout);invalidate();}}>{Object.entries(layouts).map(([key,dim])=><option key={key} value={key}>{key} · {dim.join(" × ")}</option>)}</select></label>
    {megaPostPhotoLibraryEnabled&&<details><summary>Shared MegaFlyer product photo library</summary>
      <button type="button" disabled={busy} onClick={()=>void searchLibrary()}>Find matching product photos</button>
      {library&&<><p>{library.match==="barcode"?"Barcode match":library.match==="model"?"Model suggestion":library.match==="description"?"Description suggestion — verify manually":"No match"}.</p>
      {library.photos.map(p=><label key={p.id}><input type="radio" name="shared-photo" checked={librarySelection===p.id} onChange={()=>{setLibrarySelection(p.id);setLibraryConfirmed(false);}}/>{[p.barcode_norm,p.brand_norm,p.model_norm,p.description,p.is_primary?"Primary":""].filter(Boolean).join(" · ")}</label>)}
      {!!library.photos.length&&<><label><input type="checkbox" checked={libraryConfirmed} onChange={e=>setLibraryConfirmed(e.target.checked)}/> I verified that this is the exact product being advertised.</label>
      <button type="button" disabled={busy||!libraryConfirmed||!librarySelection} onClick={()=>void chooseLibraryPhoto()}>Use selected shared photo</button></>}</>}
    </details>}
    <label>Product photo (manual upload) <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void upload(e.target.files?.[0])}/></label>
    <label>Branch name <input maxLength={80} value={branchName} disabled={!!account.branchName} onChange={e=>{setBranchName(e.target.value);invalidate();}}/></label>
    <label>Public contact details <input maxLength={100} value={contact} onChange={e=>{setContact(e.target.value);invalidate();}}/></label>
    <label>Authorized freebie description (optional) <input maxLength={100} value={freebie} onChange={e=>{setFreebie(e.target.value);invalidate();}}/></label>
    <label>Public promotional restrictions / terms <textarea maxLength={200} value={terms} onChange={e=>{setTerms(e.target.value);invalidate();}}/></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setPreview("");setPreviewCaption("");}}/> I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.</label>
    <button className="admin-button" type="button" disabled={!confirmed||!photo||!branchName.trim()||!terms.trim()} onClick={()=>void previewDraft(false)}>Generate preview</button>
    <button className="admin-button" type="button" disabled={!confirmed||!photo||!branchName.trim()||!terms.trim()||queue.length>=20} onClick={()=>void previewDraft(true)}>Add to batch</button>
   </fieldset></section>}
  {preview&&<section className="panel install-panel"><h2>3. Artwork preview</h2><img src={preview} alt="Approved promotion artwork preview" style={{width:"100%",maxWidth:500,height:"auto"}}/><textarea readOnly rows={9} value={previewCaption}/><button disabled={busy} onClick={()=>void navigator.clipboard.writeText(previewCaption).then(()=>setMessage("Caption copied.")).catch(()=>setMessage("Select caption text to copy."))}>Copy caption</button></section>}
  <section className="panel install-panel"><h2>4. Export queue ({queue.length}/20)</h2><p>Every export checks the live approval and date. Changed or expired promotions are blocked.</p>
   <label>File format <select disabled={busy} value={format} onChange={e=>setFormat(e.target.value as "png"|"jpg")}><option value="png">PNG</option><option value="jpg">JPG</option></select></label>
   {queue.map(d=><div key={d.id}><strong>{d.offer.description}</strong> · {money.format(d.offer.advertised_price!)} · {d.layout} · {d.offer.source_file}, p. {d.offer.source_page}<button disabled={busy} onClick={()=>void exportItems([d],false)}>Export image</button><button disabled={busy} onClick={()=>setQueue(q=>q.filter(x=>x.id!==d.id))}>Remove</button></div>)}
   <button className="admin-button" disabled={busy||!queue.length} onClick={()=>void exportItems(queue,true)}>Export batch ZIP</button>
  </section>
 </main>;
}
