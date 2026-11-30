"use client";
import {useEffect,useRef,useState} from "react";
import Editor,{initialDesign,validDesign,type Design} from "./editor";
import {removeEdgeWhite} from "@/lib/ptg/megapost-editor.mjs";
import "./megapost.css";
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
type Draft={id:string;offer:ArtworkOffer;branch:string;branchName:string;contact:string;photo:string;template:Template;layout:Layout;caption:string;terms:string;freebie:string;design:Design};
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
function text(ctx:CanvasRenderingContext2D,value:string,x:number,y:number,width:number,height:number,size:number,color:string,weight=700,font="Arial",effect="flat",align:"left"|"center"="center"){
 let result:string[]=[];let fs=size;
 for(;fs>=18;fs-=2){
  ctx.font=weight+" "+fs+"px "+JSON.stringify(font)+", Arial, sans-serif";const words=value.trim().replace(/\n/g," \u0001 ").split(/\s+/),lines:string[]=[];let line="";
  for(const word of words){
   if(word==="\u0001"){if(line)lines.push(line);line="";continue;}
   if(ctx.measureText(word).width>width){if(line){lines.push(line);line="";}let piece="";for(const ch of word){if(piece&&ctx.measureText(piece+ch).width>width){lines.push(piece);piece=ch;}else piece+=ch;}line=piece;continue;}
   const candidate=line?line+" "+word:word;
   if(line&&ctx.measureText(candidate).width>width){lines.push(line);line=word;}else line=candidate;
  }
  if(line)lines.push(line);result=lines;
  if(lines.length*fs*1.18<=height)break;
 }
 if(fs<18)throw Error("Artwork text is too long; shorten it before export.");
 ctx.save();ctx.textBaseline="top";ctx.textAlign=align;ctx.fillStyle=color;if(effect==="shadow"){ctx.shadowColor="#03163f";ctx.shadowBlur=4;ctx.shadowOffsetX=3;ctx.shadowOffsetY=5;}if(effect==="outline"){ctx.lineWidth=3;ctx.strokeStyle="#03163f";}result.forEach((line,i)=>{const xx=align==="left"?x:x+width/2,yy=y+i*fs*1.18;if(effect==="outline")ctx.strokeText(line,xx,yy);ctx.fillText(line,xx,yy);});ctx.restore();
}
async function cleanPhoto(src:string,tolerance:number){const img=await image(src),c=document.createElement("canvas");const factor=Math.min(1,2200/Math.max(img.naturalWidth,img.naturalHeight));c.width=Math.max(1,Math.round(img.naturalWidth*factor));c.height=Math.max(1,Math.round(img.naturalHeight*factor));const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)throw Error("Photo editing unavailable.");ctx.drawImage(img,0,0,c.width,c.height);const px=ctx.getImageData(0,0,c.width,c.height);px.data.set(removeEdgeWhite(px.data,c.width,c.height,tolerance));ctx.putImageData(px,0,0);return c.toDataURL("image/png");}
async function render(d:Draft,draftOnly=false){
 const [w,h]=layouts[d.layout];const c=document.createElement("canvas");c.width=w;c.height=h;
 const ctx=c.getContext("2d");if(!ctx)throw Error("Canvas is unavailable.");
 const g=d.design;if(!validDesign(g))throw Error("Invalid design settings.");
 const logo=await image(withBasePath("/icons/r6/FirstMegasaverHeader.png"));const photo=d.photo?await image(d.photo):null;
 const rect=(k:keyof Design["layers"])=>{const a=g.layers[k];return [a.x*w,a.y*h,a.w*w,a.h*h] as const;};
 const label=(k:keyof Design["layers"],v:string,size:number,color=g.ink,weight=800,align:"left"|"center"="center",effect="flat")=>{const [x,y,ww,hh]=rect(k);text(ctx,v,x+8,y+3,ww-16,hh-6,size,color,weight,g.font,effect,align);};
 const grad=ctx.createLinearGradient(0,0,w,h);grad.addColorStop(0,"#061943");grad.addColorStop(.47,g.background);grad.addColorStop(1,"#0876e6");ctx.fillStyle=grad;ctx.fillRect(0,0,w,h);
 ctx.fillStyle="#1975ec44";ctx.beginPath();ctx.moveTo(0,h*.54);ctx.lineTo(w,0);ctx.lineTo(w,h*.075);ctx.lineTo(0,h*.64);ctx.fill();
 ctx.fillStyle="#062b9a88";ctx.beginPath();ctx.ellipse(w*.55,h*.94,w*.75,h*.14,0,0,Math.PI*2);ctx.fill();
 const [lx,ly,lw,lh]=rect("logo");fit(ctx,logo,lx,ly,lw,lh);
 const [tx,ty,tw,th]=rect("headline");ctx.strokeStyle="#bcf5ff";ctx.lineWidth=3;ctx.beginPath();ctx.roundRect(tx-8,ty-12,tw+16,th+Math.max(26,h*.045),24);ctx.stroke();
 label("headline",g.headline||d.offer.campaign||templates[d.template].headline,Math.min(w*.085,h*.09),g.ink,900,"center",g.effect);
 if(g.subtitle)label("subtitle",g.subtitle,Math.min(w*.033,h*.039),g.ink,800);
 const [px,py,pw,ph]=rect("period");ctx.fillStyle="#fff";ctx.beginPath();ctx.roundRect(px,py,pw,ph,ph/2);ctx.fill();label("period",period(d.offer).toUpperCase(),Math.min(w*.029,h*.032),"#06378e",900);
 if(photo){const [x,y,ww,hh]=rect("photo");fit(ctx,photo,x,y,ww,hh);}
 else if(draftOnly){const [x,y,ww,hh]=rect("photo");ctx.strokeStyle="#c1e6ff";ctx.setLineDash([12,9]);ctx.strokeRect(x,y,ww,hh);ctx.setLineDash([]);label("photo","PRODUCT PHOTO",35);}
 label("details",d.offer.description,Math.min(w*.040,h*.042),g.ink,800,"left");
 if(g.wordart){text(ctx,g.wordart,w*g.wordartX,h*g.wordartY,w*.19,h*.10,Math.min(w*.034,h*.038),g.wordartColor,900,g.font,"outline");}
 const [x,y,ww,hh]=rect("price");ctx.save();ctx.beginPath();ctx.roundRect(x,y,ww,hh,hh/2);ctx.clip();ctx.fillStyle="#fff";ctx.fillRect(x,y,ww*.34,hh);ctx.fillStyle=g.accent;ctx.fillRect(x+ww*.34,y,ww*.66,hh);ctx.restore();
 const srp=d.offer.memo_srp;const fmt=(n:number)=>new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP",minimumFractionDigits:Number.isInteger(n)?0:2}).format(n);
 text(ctx,srp&&srp>0?"SRP: "+fmt(srp):"SRP: —",x+9,y+hh*.17,ww*.34-18,hh*.78,Math.min(w*.037,hh*.34),"#111111",900,g.font);
 text(ctx,d.offer.advertised_price?"NOW: "+fmt(d.offer.advertised_price):"PRICE PENDING",x+ww*.34+10,y+hh*.12,ww*.66-20,hh*.83,Math.min(w*.065,hh*.63),"#ffffff",900,g.font);
 label("footer",[d.terms,d.freebie,d.branchName,d.contact].filter(Boolean).join(" • "),Math.min(w*.028,h*.032),g.ink,700);
 if(draftOnly){ctx.save();ctx.translate(w/2,h/2);ctx.rotate(-Math.PI/7);ctx.globalAlpha=.8;ctx.fillStyle="#fff";ctx.font="900 "+Math.round(w*.078)+"px Arial";ctx.textAlign="center";ctx.strokeStyle="#a90000";ctx.lineWidth=6;ctx.strokeText("DRAFT — NOT FOR POSTING",0,0);ctx.fillText("DRAFT — NOT FOR POSTING",0,0);ctx.restore();}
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
 const [design,setDesign]=useState<Design>(()=>structuredClone(initialDesign)),[original,setOriginal]=useState(""),[autoRemove,setAutoRemove]=useState(true),[tolerance,setTolerance]=useState(24),[sidebar,setSidebar]=useState(true),[panel,setPanel]=useState("Product & promo"),[captionLang,setCaptionLang]=useState("Taglish");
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
  try{const src=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error("Photo could not be read."));reader.readAsDataURL(file);});const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");setOriginal(src);setPhoto(autoRemove?await cleanPhoto(src,tolerance):src);}catch(e){setMessage(e instanceof Error?e.message:"Invalid photo.");}
 }
 async function searchLibrary(){
  if(!offer||!megaPostPhotoLibraryEnabled)return;
  await task(async()=>{resetLibrary();invalidate();const rows=await resolveMegaPostPhotos({barcode:offer.barcode,description:offer.description});setLibrary(rows);setMessage(rows.photos.length?"Review the library match before selecting the photo.":"No shared photo found. Upload a product image manually.");});
 }
 async function chooseLibraryPhoto(){
  if(!offer||!libraryConfirmed||!library?.photos.some(p=>p.id===librarySelection))return;
  await task(async()=>{invalidate();const src=await getMegaPostPhoto(librarySelection);const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");setOriginal(src);setPhoto(autoRemove?await cleanPhoto(src,tolerance):src);setMessage("Shared product photo selected. Confirm the artwork and source terms before export.");});
 }
 function buildDraft():Draft{
  if(!offer||!validApproval(offer,philippineToday())||!confirmed||!photo||!branchName.trim()||!terms.trim())throw Error("An active approved offer, photo, branch name, terms and confirmation are required.");
  const caption=[captionLang==="Taglish"?"Sulit na deals, para sa iyo!":captionLang==="Filipino"?"Sulitin ang alok ngayong promo!":"Discover our latest promotional offer!",offer.campaign||templates[template].headline,offer.description,money.format(offer.advertised_price!),freebie.trim(),period(offer),branchName.trim(),contact.trim(),terms.trim()].filter(Boolean).join("\n\n");
  return {id:crypto.randomUUID(),offer:{...offer},branch:branch.trim(),branchName:branchName.trim(),contact:contact.trim(),photo,template,layout,caption,terms:terms.trim(),freebie:freebie.trim(),design:structuredClone(design)};
 }
 async function verify(d:Draft){const rows=await candidates(d.offer.barcode,d.branch);if(!sameApproval(d.offer,rows.find(o=>o.offer_id===d.offer.offer_id),philippineToday()))throw Error("Approval or price changed for "+d.offer.barcode+". Reopen the promotion and review it again.");}
 async function designPreview(){await task(async()=>{if(!offer)throw Error("Select a promotion first.");const d:Draft={id:crypto.randomUUID(),offer,branch,branchName,contact,photo,template,layout,caption:"",terms,freebie,design:structuredClone(design)};const c=await render(d,true);setPreview(c.toDataURL("image/png"));setPreviewCaption("");});}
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
 return <main className="mp-shell">
  <header className="mp-header"><img src={withBasePath("/icons/r6/Approved.megapost.svg")} alt=""/><strong>MegaPost Studio</strong><span>Social Media Advertisement Generator</span><Link href="/studios/">Workspace</Link></header>
  <aside className={"mp-sidebar "+(sidebar?"expanded":"")}><button type="button" onClick={()=>setSidebar(!sidebar)} aria-label="Toggle sidebar">☰</button>{["Product & promo","Templates","Photos & assets","Layout & layers","Text & WordArt","Branding & footer","Captions","Projects","Export"].map((p,i)=><button type="button" key={p} title={p} aria-label={p} className={panel===p?"active":""} onClick={()=>{setPanel(p);document.getElementById(p==="Product & promo"?"mp-product":p==="Export"?"mp-export":"mp-design")?.scrollIntoView({behavior:"smooth"});}}><span>{["⌕","▧","▣","▤","T","◈","✎","▱","↓"][i]}</span>{sidebar&&p}</button>)}</aside><div className="mp-work">
  <section className="hero"><h1>MegaPost Studio</h1><p>Template-driven product advertisements using independently authorized central promotion amounts. No automatic publication.</p><Link href="/studios/">Back to Creative Studios</Link></section>
  {message&&<p role="status">{message}</p>}
  <section id="mp-product" className="panel install-panel"><h2>1. Select active promotion</h2>
   <label>Branch code <input value={branch} disabled={busy||!!account.branchCode} onChange={e=>{setBranch(e.target.value);setOffers([]);setSelected("");setPhoto("");invalidate();}}/></label>
   <label>Exact product barcode <input value={barcode} disabled={busy} onChange={e=>{setBarcode(e.target.value);setOffers([]);setSelected("");setPhoto("");invalidate();}}/></label>
   <button className="admin-button" disabled={busy||!barcode.trim()||!branch.trim()} onClick={()=>void lookup()}>Find active offers</button>
   {offers.map(o=><label key={o.offer_id}><input type="radio" name="offer" checked={selected===o.offer_id} disabled={busy} onChange={()=>{setSelected(o.offer_id);setPhoto("");setOriginal("");resetLibrary();invalidate();setDesign(d=>({...d,headline:o.campaign&&/payday/i.test(o.campaign)?"PAYDAY\nSULIT BUYS":o.campaign||"SPECIAL PROMOTION",subtitle:o.campaign&&/payday/i.test(o.campaign)?"Gawin nating sulit ang Payday mo!":""}));}}/><strong>{o.description}</strong> · {o.campaign||"Promotion"} · {period(o)}<small> · {o.source_file}, page {o.source_page} · {validApproval(o,philippineToday())?money.format(o.advertised_price!):"Advertising authorization required"}</small></label>)}
  </section>
  {offer&&<section id="mp-design" className="panel install-panel"><h2>2. Artwork and caption</h2><p>{eligible?<>Authorized advertising amount: <strong>{money.format(offer.advertised_price!)}</strong></>:<>Draft only — an independently approved advertising price is required before export.</>}. Tag This and cash are not used as fallbacks.</p>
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
    <a href={"https://www.1stmegasaver.com.ph/?s="+encodeURIComponent(offer.description)} target="_blank" rel="noopener noreferrer">Search official 1st Megasaver website (open product, then import its photo)</a>
    <label><input type="checkbox" checked={autoRemove} onChange={e=>setAutoRemove(e.target.checked)}/> Automatically remove edge-connected white background</label>
    <label>Background sensitivity <input type="range" min={0} max={70} value={tolerance} onChange={e=>setTolerance(+e.target.value)}/></label><div className="mp-row"><button type="button" disabled={!original} onClick={()=>void task(async()=>{setPhoto(await cleanPhoto(original,tolerance));invalidate();})}>Remove white background</button><button type="button" disabled={!original} onClick={()=>{setPhoto(original);invalidate();}}>Restore original</button></div>
    {photo&&<img className="mp-photo" src={photo} alt="Selected product cutout"/>}
    <label>Product photo (manual upload) <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void upload(e.target.files?.[0])}/></label>
    <Editor design={design} change={d=>{setDesign(d);setConfirmed(false);}} preview={preview} ratio={layouts[layout][0]/layouts[layout][1]}/>
    <button type="button" onClick={()=>void designPreview()}>Refresh draft preview</button>
    <label>Caption language <select value={captionLang} onChange={e=>{setCaptionLang(e.target.value);invalidate();}}>{["Taglish","English","Filipino"].map(v=><option key={v}>{v}</option>)}</select></label>
    <label>Branch name <input maxLength={80} value={branchName} disabled={!!account.branchName} onChange={e=>{setBranchName(e.target.value);invalidate();}}/></label>
    <label>Public contact details <input maxLength={100} value={contact} onChange={e=>{setContact(e.target.value);invalidate();}}/></label>
    <label>Authorized freebie description (optional) <input maxLength={100} value={freebie} onChange={e=>{setFreebie(e.target.value);invalidate();}}/></label>
    <label>Public promotional restrictions / terms <textarea maxLength={200} value={terms} onChange={e=>{setTerms(e.target.value);invalidate();}}/></label>
    <label><input type="checkbox" checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setPreview("");setPreviewCaption("");}}/> I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.</label>
    <button className="admin-button" type="button" disabled={!eligible||!confirmed||!photo||!branchName.trim()||!terms.trim()} onClick={()=>void previewDraft(false)}>Generate preview</button>
    <button className="admin-button" type="button" disabled={!eligible||!confirmed||!photo||!branchName.trim()||!terms.trim()||queue.length>=20} onClick={()=>void previewDraft(true)}>Add to batch</button>
   </fieldset></section>}
  {preview&&<section className="panel install-panel"><h2>3. Artwork preview</h2><img src={preview} alt="Approved promotion artwork preview" style={{width:"100%",maxWidth:500,height:"auto"}}/><textarea readOnly rows={9} value={previewCaption}/><button disabled={busy} onClick={()=>void navigator.clipboard.writeText(previewCaption).then(()=>setMessage("Caption copied.")).catch(()=>setMessage("Select caption text to copy."))}>Copy caption</button></section>}
  <section id="mp-export" className="panel install-panel"><h2>4. Export queue ({queue.length}/20)</h2><p>Every export checks the live approval and date. Changed or expired promotions are blocked.</p>
   <label>File format <select disabled={busy} value={format} onChange={e=>setFormat(e.target.value as "png"|"jpg")}><option value="png">PNG</option><option value="jpg">JPG</option></select></label>
   {queue.map(d=><div key={d.id}><strong>{d.offer.description}</strong> · {money.format(d.offer.advertised_price!)} · {d.layout} · {d.offer.source_file}, p. {d.offer.source_page}<button disabled={busy} onClick={()=>void exportItems([d],false)}>Export image</button><button disabled={busy} onClick={()=>setQueue(q=>q.filter(x=>x.id!==d.id))}>Remove</button></div>)}
   <button className="admin-button" disabled={busy||!queue.length} onClick={()=>void exportItems(queue,true)}>Export batch ZIP</button>
  </section>
 </div></main>;
}
