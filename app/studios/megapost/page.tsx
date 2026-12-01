"use client";
import {useEffect,useMemo,useRef,useState,type MouseEvent} from "react";
import Editor,{initialDesign,validDesign,priceStyleOf,type Design} from "./editor";
import {fontStack,loadArtworkFonts} from "./font-library";
import {offerFields,draftOverride,drawWordarts,type TextSource,type TextSlot,type TextStyle} from "./text-editing";
import {sharpenOpaque,layerKeys,removeEdgeWhite,removeConnectedGap,prepareProductCutout,cutoutStatus,smoothCutout,photoWorkingSize,adaptiveLogoPanel} from "@/lib/ptg/megapost-editor.mjs";
import "./megapost.css";
import LocalRecoveryPanel from "@/components/r6-local-recovery-panel";
import {useLocalLabDraft,isLocalDraftImage} from "@/lib/ptg/r6-local-draft";
import TemplateManager,{type CustomTemplate} from "./template-manager";
import Link from "next/link";
import LogoutButton from "@/app/dashboard/logout-button";
import {invokePtgAuth,type EdgeAuthResponse,getPtgAppSessionId} from "@/lib/ptg/auth-client";
import {requestPtgLogos} from "@/lib/ptg/edge-assets";
import {invokePtgData} from "@/lib/ptg/edge-api";
import {withBasePath} from "@/lib/base-path";
import {megaPostPhotoLibraryEnabled,resolveMegaPostPhotos,getMegaPostPhoto,type SharedPhotoResult} from "@/lib/ptg/megapost-photo-library";
import {philippineToday} from "@/lib/ptg/price-validation.mjs";
import {templates,layouts,validApproval,selectedArtworkPrice,sameSelectedArtwork,safeFileName,storeZip,type ArtworkOffer} from "@/lib/ptg/megapost-artwork.mjs";
type Account=NonNullable<EdgeAuthResponse["account"]>;
type Template=keyof typeof templates;
type PresetLayout=keyof typeof layouts;
type Layout=PresetLayout|"custom";
type CanvasSize=readonly [number,number];
const defaultCustomSize:CanvasSize=[1080,1080];
const isCustomSize=(value:unknown):value is CanvasSize=>Array.isArray(value)&&value.length===2&&value.every(dimension=>Number.isInteger(dimension)&&dimension>=480&&dimension<=2160);
const canvasSize=(layout:Layout,custom?:CanvasSize):CanvasSize=>layout==="custom"?custom??defaultCustomSize:layouts[layout];
const studioMenus = [["Projects","▱"],["Templates","▧"],["Product Lookup","⌕"],["Product Photos","▣"],["Canvas & Layout","▤"],["Text & WordArt","T"],["Background & Decorations","◈"],["Branch Information","⌂"],["Export Artwork","↓"],["Settings","⚙"]] as const;
type StudioMenu = (typeof studioMenus)[number][0];
type Slide={project:SavedProject;thumbnail?:string;label?:string;cachedOffers?:ArtworkOffer[];cachedHistorical?:ArtworkOffer;cachedScope?:PromotionScope};
type SavedProject={slides?:Slide[];activeSlide?:number;catalogLabel?:string;catalogBrand?:string;localUi?:{title:string;panel:StudioMenu;zoom:number;format:ExportFormat;scale:number;quality:number};version:1;branch:string;barcode:string;offerId:string;branchName:string;contact:string;photo:string;original:string;template:Template;layout:Layout;customSize?:CanvasSize;terms:string;freebie:string;design:Design;captionLang:string};
function projectDb(){return new Promise<IDBDatabase>((resolve,reject)=>{const req=indexedDB.open("megapost-projects-v1",1);req.onupgradeneeded=()=>{req.result.createObjectStore("drafts");};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(Error("Local project storage unavailable."));});}
let localWriteChain:Promise<unknown>=Promise.resolve();
function writeLocalProject(key:string,value:SavedProject|null){const pending=localWriteChain.catch(()=>{}).then(()=>projectAccess(key,value));localWriteChain=pending;return pending;}
async function projectAccess(key:string,value?:SavedProject|null){const db=await projectDb();try{return await new Promise<SavedProject|undefined>((resolve,reject)=>{const tx=db.transaction("drafts",value!==undefined?"readwrite":"readonly"),store=tx.objectStore("drafts"),req=value===null?store.delete(key):value?store.put(value,key):store.get(key);let result:SavedProject|undefined;req.onsuccess=()=>{if(!value)result=req.result;};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(Error("Project storage failed."));tx.onabort=()=>reject(Error("Project storage aborted."));});}finally{db.close();}}
type CloudProject={id:string;title:string;revision:number;updated_at:string;can_edit:boolean};
type CatalogProduct={barcode:string;description:string;brand:string|null;category:string|null;sub_category:string|null};
type CloudPhoto={id:string;barcode:string;description:string;source:string;created_at:string};
type PromotionScope="active"|"upcoming"|"expired"|"regular";
type OfficialPhoto={title:string;barcode:string;match:string;source:string;original:string;preview:string};
// Same public, fixed-destination catalog used by MegaFlyer. Never send PTG credentials.
const flyerCatalog="https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-catalog";
function officialURL(raw:unknown,prefix:string){if(typeof raw!=="string"||raw.length>2048)return null;try{const u=new URL(raw);return u.origin==="https://www.1stmegasaver.com.ph"&&!u.username&&!u.password&&!u.hash&&u.pathname.startsWith(prefix)?u.href:null;}catch{return null;}}
async function storeCatalog(fields:Record<string,string>){
 const url=flyerCatalog+"?"+new URLSearchParams(fields).toString();
 for(let attempt=0;attempt<2;attempt++){
  try{
   const response=await fetch(url,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(18000)});
   if(response.ok)return response;
   if(attempt===0&&[502,503,504].includes(response.status)){await response.body?.cancel();continue;}
   throw Error("Official catalog returned HTTP "+response.status+".");
  }catch(error){if(attempt===1)throw error;}
 }
 throw Error("Official catalog unavailable.");
}
function dataURL(blob:Blob):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error("Photo could not be read."));reader.readAsDataURL(blob);});}
const templateProduct:ArtworkOffer={offer_id:"",memo_id:"",barcode:"",description:"Product details",campaign:"",valid_from:"",valid_to:"",source_file:"",source_page:0,price_conflict:false,approval_id:null,advertised_price:null};
type Draft={brandLogo?:string;id:string;offer:ArtworkOffer;branch:string;branchName:string;contact:string;photo:string;template:Template;layout:Layout;customSize?:CanvasSize;caption:string;terms:string;freebie:string;design:Design};
const enabled=process.env.NEXT_PUBLIC_PTG_ENABLE_MEGAPOST_STUDIO==="true";
const money=new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP",minimumFractionDigits:2});
const allowed=(a:Account|undefined)=>!!a&&!a.mustChangePassword&&(a.role==="SYSTEM_ADMIN"||a.role==="BRANCH_ADMIN"||(a.role==="BRANCH_USER"&&a.legacyRole.trim().toUpperCase()==="TEAM LEADER"));
const date=(s:string)=>{const d=new Date(s+"T00:00:00Z");return Number.isFinite(d.getTime())?d.toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"}):"Verify period";};
const period=(o:ArtworkOffer)=>o.source_kind==="srp"?"Regular selling price":o.valid_from&&o.valid_to?(o.valid_from===o.valid_to?date(o.valid_from):date(o.valid_from)+" to "+date(o.valid_to)):"No active promotion period";
function sourceText(o:ArtworkOffer|undefined,draft=false):Pick<TextSource,"offerId"|"barcode"|"details"|"period"|"srp"|"promo">{
 const p=o??templateProduct,amount=selectedArtworkPrice(o,philippineToday())??(draft&&o?.valid_from?selectedArtworkPrice(o,o.valid_from):null),srp=o?.display_srp??o?.memo_srp;
 return {offerId:p.offer_id,barcode:p.barcode,details:p.product_description||p.description,period:period(p),srp:typeof srp==="number"?String(srp):"",promo:amount===null?"":String(amount)};
}
function hasUnverifiedText(d:Design,o:ArtworkOffer|undefined){const src=sourceText(o),over=offerFields(d,src.offerId,src.barcode);return draftOverride(d,src)||(over?.details!==undefined&&!over.details.trim());}
const branchFooter=(code:string,name="")=>code.trim().toUpperCase()==="STG"?{name:"1st Megasaver Santiago",contact:"0919-081-7993 / 0919-079-5426"}:{name,contact:""};
const requiredLayers={photo:"Product photo",details:"Product details",price:"Price box",period:"Promo period",footer:"Footer / terms"} as const;
function missingRequiredLayers(design:Design){return (Object.keys(requiredLayers) as (keyof typeof requiredLayers)[]).filter(key=>{const options=design.layerOptions?.[key];return options?.hidden||options?.opacity===0;});}
function canShowRequiredLayers(design:Design){return missingRequiredLayers(design).length===0;}
function image(src:string,crossOrigin=false):Promise<HTMLImageElement>{
 return new Promise((resolve,reject)=>{const i=new Image();if(crossOrigin)i.crossOrigin="anonymous";i.onload=()=>resolve(i);i.onerror=()=>reject(Error("Artwork image could not be loaded."));i.src=src;});
}
function fit(ctx:CanvasRenderingContext2D,img:HTMLImageElement,x:number,y:number,w:number,h:number,fill=false){
 if(!img.naturalWidth||!img.naturalHeight)throw Error("Invalid image dimensions.");
 const factor=(fill?Math.max:Math.min)(w/img.naturalWidth,h/img.naturalHeight),iw=img.naturalWidth*factor,ih=img.naturalHeight*factor;
 ctx.save();
 ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";ctx.drawImage(img,x+(w-iw)/2,y+(h-ih)/2,iw,ih);
 ctx.restore();
}
// Measure actual glyph widths; reject overflowing content instead of clipping public terms.
function text(ctx:CanvasRenderingContext2D,value:string,x:number,y:number,width:number,height:number,size:number,color:string,weight=700,font="Arial",effect="flat",align:"left"|"center"|"right"="center",minSize=18,appearance?:TextStyle){
 if(!value.trim())return;
 if(appearance){font=appearance.font??font;size=appearance.size??size;minSize=Math.min(minSize,size);color=appearance.color??color;weight=appearance.bold===undefined?weight:appearance.bold?900:400;effect=appearance.effect??effect;align=appearance.align??align;}
 let result:string[]=[];let fs=Math.max(size,minSize);
 for(;fs>=minSize;fs-=2){
  ctx.font=(appearance?.italic?"italic ":"")+weight+" "+fs+"px "+fontStack(font);const words=value.trim().replace(/\n/g," \u0001 ").split(/\s+/),lines:string[]=[];let line="";
  for(const word of words){
   if(word==="\u0001"){if(line)lines.push(line);line="";continue;}
   if(ctx.measureText(word).width>width){if(line){lines.push(line);line="";}let piece="";for(const ch of word){if(piece&&ctx.measureText(piece+ch).width>width){lines.push(piece);piece=ch;}else piece+=ch;}line=piece;continue;}
   const candidate=line?line+" "+word:word;
   if(line&&ctx.measureText(candidate).width>width){lines.push(line);line=word;}else line=candidate;
  }
  if(line)lines.push(line);result=lines;
  if(lines.length*fs*1.18<=height)break;
 }
 if(fs<minSize)throw Error("Artwork text is too long; shorten it before export.");
 ctx.save();ctx.textBaseline="alphabetic";ctx.textAlign=align;ctx.fillStyle=color;
 const secondary=appearance?.secondary??"#03163f";
 if(effect==="gradient"){const gradient=ctx.createLinearGradient(0,y,0,y+height);gradient.addColorStop(0,color);gradient.addColorStop(1,secondary);ctx.fillStyle=gradient;}
 if(effect==="shadow"){ctx.shadowColor=secondary;ctx.shadowBlur=4;ctx.shadowOffsetX=3;ctx.shadowOffsetY=5;}
 if(effect==="outline"){ctx.lineWidth=appearance?Math.max(2,fs*.08):3;ctx.strokeStyle=secondary;ctx.lineJoin="round";}const step=fs*1.18;
 const bounds=result.map((line,i)=>{const m=ctx.measureText(line);return {top:i*step-(m.actualBoundingBoxAscent||fs*.8),bottom:i*step+(m.actualBoundingBoxDescent||0)};});
 const top=Math.min(...bounds.map(v=>v.top)),bottom=Math.max(...bounds.map(v=>v.bottom));
 const baseline=y+(height-(bottom-top))/2-top;
 result.forEach((line,i)=>{const xx=align==="left"?x:align==="right"?x+width:x+width/2,yy=baseline+i*step;if(effect==="3d"){ctx.save();ctx.fillStyle=secondary;for(let j=Math.max(2,Math.round(fs*.1));j>=1;j--)ctx.fillText(line,xx+j,yy+j);ctx.restore();}if(effect==="outline")ctx.strokeText(line,xx,yy);ctx.fillText(line,xx,yy);});ctx.restore();
}
async function cleanPhoto(src:string,tolerance:number,protect=true){const img=await image(src),c=document.createElement("canvas");const [width,height]=photoWorkingSize(img.naturalWidth,img.naturalHeight);c.width=width;c.height=height;const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)throw Error("Photo editing unavailable.");ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";ctx.drawImage(img,0,0,c.width,c.height);const px=ctx.getImageData(0,0,c.width,c.height);px.data.set(prepareProductCutout(px.data,c.width,c.height,tolerance,protect));ctx.putImageData(px,0,0);return c.toDataURL("image/png");}
type OutlinePoint={x:number;y:number};
async function outlinePhoto(src:string,points:OutlinePoint[]){
 if(points.length<3||points.length>100)throw Error("Mark at least three outline points.");
 const img=await image(src),c=document.createElement("canvas");const [width,height]=photoWorkingSize(img.naturalWidth,img.naturalHeight);c.width=width;c.height=height;
 const ctx=c.getContext("2d");if(!ctx)throw Error("Photo editing unavailable.");
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";ctx.beginPath();points.forEach((p,i)=>{if(i)ctx.lineTo(p.x*width,p.y*height);else ctx.moveTo(p.x*width,p.y*height);});ctx.closePath();ctx.clip();ctx.drawImage(img,0,0,width,height);
 return c.toDataURL("image/png");
}
async function cleanGap(src:string,x:number,y:number,tolerance:number){
 const img=await image(src),c=document.createElement("canvas");const [width,height]=photoWorkingSize(img.naturalWidth,img.naturalHeight);c.width=width;c.height=height;
 const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)throw Error("Photo editing unavailable.");
 ctx.drawImage(img,0,0,c.width,c.height);const px=ctx.getImageData(0,0,c.width,c.height);
 px.data.set(smoothCutout(removeConnectedGap(px.data,c.width,c.height,Math.min(c.width-1,Math.max(0,Math.floor(x*c.width))),Math.min(c.height-1,Math.max(0,Math.floor(y*c.height))),tolerance),c.width,c.height));
 ctx.putImageData(px,0,0);return c.toDataURL("image/png");
}
function luminance(rgb:number[]){return rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);}
function hexRGB(hex:string){return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));}
function mixColor(hex:string,target:number[],amount:number){return "rgb("+hexRGB(hex).map((v,i)=>Math.round(v*(1-amount)+target[i]*amount)).join(",")+")";}
function prepareBrand(img:HTMLImageElement){
 const c=document.createElement("canvas"),f=Math.min(1,1200/Math.max(img.naturalWidth,img.naturalHeight));c.width=Math.max(1,Math.round(img.naturalWidth*f));c.height=Math.max(1,Math.round(img.naturalHeight*f));
 const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)return {source:img,ink:.5,opaque:true,hasDarkDetail:true};
 ctx.drawImage(img,0,0,c.width,c.height);
 try{
  const px=ctx.getImageData(0,0,c.width,c.height),data=px.data;
  // Keep official logo artwork untouched except for its edge-connected matte.
  const cleaned=removeEdgeWhite(data,c.width,c.height,6);
  let count=0,total=0,opaque=0,dark=0;
  for(let i=0;i<cleaned.length;i+=4){if(cleaned[i+3]>220){opaque++;const value=luminance([cleaned[i],cleaned[i+1],cleaned[i+2]]);total+=value;if(value<.22)dark++;count++;}}
  if(!count)return {source:img,ink:.5,opaque:true,hasDarkDetail:true};
  px.data.set(cleaned);ctx.putImageData(px,0,0);
  return {source:c,ink:total/count,opaque:opaque/(c.width*c.height)>.93,hasDarkDetail:dark>Math.max(3,count*.002)};
 }catch{return {source:img,ink:.5,opaque:true,hasDarkDetail:true};}
}
function visiblePhotoBounds(photo:HTMLImageElement){
 const w=photo.naturalWidth,h=photo.naturalHeight,full={x:0,y:0,w,h};
 // Sample at bounded resolution to keep repeated preview generation responsive.
 const c=document.createElement("canvas"),factor=Math.min(1,640/Math.max(w,h));
 c.width=Math.max(1,Math.round(w*factor));c.height=Math.max(1,Math.round(h*factor));
 const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)return full;
 ctx.drawImage(photo,0,0,c.width,c.height);
 const px=ctx.getImageData(0,0,c.width,c.height).data;
 let l=c.width,t=c.height,r=-1,b=-1;
 for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(px[(y*c.width+x)*4+3]>12){l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);}
 if(r<l||b<t)return full;
 // Small margin retains soft product edges and original shadows.
 const left=Math.max(0,Math.floor((l-2)*w/c.width)),top=Math.max(0,Math.floor((t-2)*h/c.height));
 return {x:left,y:top,w:Math.min(w,Math.ceil((r+3)*w/c.width))-left,h:Math.min(h,Math.ceil((b+3)*h/c.height))-top};
}
// Sharpen only opaque interior pixels at the actual output size; do not alter cutout alpha.
function sharpenedProduct(photo:HTMLImageElement,b:{x:number;y:number;w:number;h:number},width:number,height:number,strength:number){
 if(strength===0)return null;
 const c=document.createElement("canvas"),factor=Math.min(1,4096/Math.max(width,height),Math.sqrt(12000000/(width*height)));c.width=Math.max(1,Math.round(width*factor));c.height=Math.max(1,Math.round(height*factor));
 const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)return null;
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";ctx.drawImage(photo,b.x,b.y,b.w,b.h,0,0,c.width,c.height);
 try{const px=ctx.getImageData(0,0,c.width,c.height);px.data.set(sharpenOpaque(px.data,c.width,c.height,strength));
 ctx.putImageData(px,0,0);}catch{return null;}
 return c;
}
async function render(d:Draft,draftOnly=false,scale=1){
 const [w,h]=canvasSize(d.layout,d.customSize);const c=document.createElement("canvas");c.width=w*scale;c.height=h*scale;
 const ctx=c.getContext("2d");if(!ctx)throw Error("Canvas is unavailable.");
 ctx.scale(scale,scale);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
 const g=d.design;if(!validDesign(g))throw Error("Invalid design settings.");
 await loadArtworkFonts(g);
 const source=sourceText(d.offer,draftOnly),over=offerFields(g,source.offerId,source.barcode);
 if(hasUnverifiedText(g,d.offer))draftOnly=true;
 const logo=await image(withBasePath("/icons/r6/FirstMegasaverHeader.png"));const photo=d.photo?await image(d.photo):null;
 const brandArtwork=d.brandLogo?await image(d.brandLogo,true).catch(()=>null):null;
 const preparedBrand=brandArtwork?prepareBrand(brandArtwork):null;
 let activeRect:Design["layers"][keyof Design["layers"]]|undefined;
 const rect=(k:keyof Design["layers"])=>{const a=activeRect??g.layers[k];return [a.x*w,a.y*h,a.w*w,a.h*h] as const;};
 const appearance=(k:TextSlot)=>g.textEditing?.styles?.[k];
 const label=(k:keyof Design["layers"],v:string,size:number,color=g.ink,weight=800,align:"left"|"center"|"right"="center",effect="flat")=>{const [x,y,ww,hh]=rect(k);text(ctx,v,x+8,y+3,ww-16,hh-6,size,color,weight,g.font,effect,align,18,appearance(k as TextSlot));};
 if(g.backgroundMode==="solid"){
  ctx.fillStyle=g.background;ctx.fillRect(0,0,w,h);
 }else if(g.backgroundMode!=="transparent"){
  const grad=ctx.createLinearGradient(0,0,w,h);grad.addColorStop(0,mixColor(g.background,[0,0,0],.58));grad.addColorStop(.47,g.background);grad.addColorStop(1,mixColor(g.background,[255,255,255],.19));ctx.fillStyle=grad;ctx.fillRect(0,0,w,h);
  ctx.fillStyle=mixColor(g.background,[255,255,255],.24);ctx.globalAlpha=.24;ctx.beginPath();ctx.moveTo(0,h*.54);ctx.lineTo(w,0);ctx.lineTo(w,h*.075);ctx.lineTo(0,h*.64);ctx.fill();ctx.globalAlpha=1;
  ctx.fillStyle=mixColor(g.background,[0,0,0],.4);ctx.globalAlpha=.4;ctx.beginPath();ctx.ellipse(w*.55,h*.94,w*.75,h*.14,0,0,Math.PI*2);ctx.fill();ctx.globalAlpha=1;
 }
 if(g.backgroundArtwork)fit(ctx,await image(g.backgroundArtwork),0,0,w,h,false);
 const layers:Record<keyof Design["layers"],()=>void>={
  logo:()=>{
   const [lx,ly,lw,lh]=rect("logo");fit(ctx,logo,lx,ly,lw,lh);
  },
  headline:()=>{
   const [tx,ty,tw,th]=rect("headline");ctx.strokeStyle="#bcf5ff";ctx.lineWidth=3;ctx.beginPath();ctx.roundRect(tx-8,ty-8,tw+16,th+16+(g.subtitle?Math.max(0,h*.038):0),24);ctx.stroke();
   label("headline",g.headline||d.offer.campaign||templates[d.template].headline,Math.min(w*.085,h*.09),g.ink,900,"center",g.effect);
  },
  subtitle:()=>{
   if(g.subtitle)label("subtitle",g.subtitle,Math.min(w*.033,h*.039),g.ink,800);
  },
  period:()=>{
   const [px,py,pw,ph]=rect("period");ctx.fillStyle="#fff";ctx.beginPath();ctx.roundRect(px,py,pw,ph,ph/2);ctx.fill();label("period",over?.period??period(d.offer),Math.min(w*.029,h*.032),"#06378e",900);
  },
  photo:()=>{
   const [x,y,ww,hh]=rect("photo");
   // A platform is a reusable part of the photo layer, not baked into the photo.
   const cx=x+ww/2, cy=y+hh*.91, rx=ww*.48, ry=hh*.065;
   const mode=g.photoBackdrop??"blend";
   ctx.save();ctx.beginPath();ctx.rect(x,y,ww,hh);ctx.clip();
   if(mode!=="cutout"){
   const glow=ctx.createRadialGradient(cx,cy,0,cx,cy,Math.max(ww,hh)*.55);
   const tint=mixColor(g.background,[255,255,255],mode==="spotlight"?.65:.35);
   glow.addColorStop(0,tint);glow.addColorStop(1,"transparent");
   ctx.globalAlpha=mode==="spotlight"?.8:mode==="matched"?.20:.40;
   ctx.fillStyle=glow;ctx.fillRect(x,y,ww,hh);ctx.globalAlpha=1;
   if(mode==="matched"){const panel=ctx.createRadialGradient(cx,y+hh*.5,0,cx,y+hh*.5,Math.max(ww,hh)*.6);panel.addColorStop(0,mixColor(g.background,[255,255,255],.12));panel.addColorStop(1,"transparent");ctx.fillStyle=panel;ctx.fillRect(x,y,ww,hh); }
   const base=ctx.createLinearGradient(0,cy,0,cy+ry*2);
   base.addColorStop(0,mixColor(g.background,[255,255,255],.25));base.addColorStop(1,mixColor(g.background,[0,0,0],.65));
   ctx.fillStyle=base;ctx.beginPath();ctx.ellipse(cx,cy+ry*.65,rx,ry*1.1,0,0,Math.PI*2);ctx.fill();
   const top=ctx.createLinearGradient(0,cy-ry,0,cy+ry);
   top.addColorStop(0,mixColor(g.background,[255,255,255],.75));top.addColorStop(1,mixColor(g.background,[255,255,255],.25));
   ctx.fillStyle=top;ctx.beginPath();ctx.ellipse(cx,cy,rx,ry,0,0,Math.PI*2);ctx.fill();
   ctx.strokeStyle=mixColor(g.background,[255,255,255],.72);ctx.lineWidth=Math.max(1,w*.002);ctx.stroke();
   }
   if(photo){
    const fill=g.layerOptions?.photo?.imageFit==="fill";
    const ph=hh*.84;
    // Fit visible alpha bounds, not empty photo margins; the product base rests on the stage.
    const b=visiblePhotoBounds(photo),f=fill?Math.max(ww/b.w,ph/b.h):Math.min(ww/b.w,ph/b.h);
    const iw=b.w*f,ih=b.h*f;
    ctx.save();ctx.beginPath();ctx.rect(x,y,ww,cy-y+1);ctx.clip();
    if(mode!=="cutout"){ctx.shadowColor="#00000055";ctx.shadowBlur=Math.max(1,w*.006);ctx.shadowOffsetY=Math.max(1,w*.002);}
    ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";const sharp=sharpenedProduct(photo,b,iw*scale,ih*scale,g.photoSharpness??42);if(sharp)ctx.drawImage(sharp,cx-iw/2,cy-ih,iw,ih);else ctx.drawImage(photo,b.x,b.y,b.w,b.h,cx-iw/2,cy-ih,iw,ih);
    ctx.restore();
   }
   ctx.restore();
   if(!photo&&draftOnly){ctx.save();ctx.setLineDash([12,9]);ctx.strokeStyle="#c1e6ff";ctx.strokeRect(x,y,ww,hh*.82);ctx.restore();text(ctx,"PRODUCT PHOTO",x+8,y+hh*.35,ww-16,hh*.35,35,g.ink,800,g.font);}

  },
  details:()=>{
   const description=over?.details??source.details;
   const size=Math.min(w*.04,h*.042);
   if(brandArtwork){
    const [x,y,width,height]=rect("details");
    const horizontal=width/height>=3.2;
    const logoWidth=horizontal?width*.27:width,logoHeight=horizontal?height*.90:height*.31;
    ctx.save();ctx.beginPath();ctx.rect(x,y,width,height);ctx.clip();
    const treatment=g.logoTreatment??"auto";
    if(treatment==="original"||!preparedBrand){fit(ctx,brandArtwork,x+8,y+3,Math.max(1,logoWidth-16),logoHeight);}
    else{
     const source=preparedBrand.source,sw=source instanceof HTMLImageElement?source.naturalWidth:source.width,sh=source instanceof HTMLImageElement?source.naturalHeight:source.height;
     const f=Math.min(Math.max(1,logoWidth-28)/sw,Math.max(1,logoHeight-12)/sh),iw=sw*f,ih=sh*f,lx=x+(logoWidth-iw)/2,ly=y+3+(logoHeight-ih)/2;
     const tone=treatment==="auto"?(preparedBrand.opaque||preparedBrand.hasDarkDetail&&luminance(hexRGB(g.background))<.35?"light":adaptiveLogoPanel(preparedBrand.ink,luminance(hexRGB(g.background)))):treatment;
     if(tone!=="none"){ctx.fillStyle=tone==="light"?"#f7f9fc":"#182333";ctx.beginPath();ctx.roundRect(lx-6,ly-5,iw+12,ih+10,Math.min(12,ih*.18));ctx.fill();}
     ctx.drawImage(source,lx,ly,iw,ih);
    }
    if(horizontal)text(ctx,description,x+logoWidth+8,y+3,width-logoWidth-16,height-6,size,g.ink,800,g.font,"flat","right",12,appearance("details"));
    else text(ctx,description,x+8,y+logoHeight+7,width-16,height-logoHeight-9,size,g.ink,800,g.font,"flat","right",12,appearance("details"));
    ctx.restore();
   }else label("details",[d.offer.brand,description].filter(Boolean).join("\n"),size,g.ink,800,"right");
  },
  price:()=>{
   const [x,y,ww,hh]=rect("price");
   const srp=over?.srp===undefined?d.offer.display_srp??d.offer.memo_srp:over.srp.trim()?Number(over.srp):undefined;
   const showSrp=d.offer.source_kind!=="srp"&&typeof srp==="number"&&srp>0;
   const srpWidth=showSrp?ww*.34:0;
   const fmt=(n:number)=>new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP",minimumFractionDigits:Number.isInteger(n)?0:2}).format(n);
   const p=priceStyleOf(g),radius=Math.min(ww/2,hh/2*p.radius/100);
   const fillPart=(px:number,pw:number,mode:string,start:string,end:string)=>{
    if(mode==="transparent")return;
    if(mode==="gradient"){const gradient=ctx.createLinearGradient(0,y,0,y+hh);gradient.addColorStop(0,start);gradient.addColorStop(1,end);ctx.fillStyle=gradient;}
    else ctx.fillStyle=start;
    ctx.fillRect(px,y,pw,hh);
   };
   function contrast(mode:string,start:string,end:string,manual:string){
    if(!p.autoContrast)return manual;
    const colors=mode==="transparent"?[g.background]:mode==="gradient"?[start,end]:[start];
    const luminance=(hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
    const values=colors.map(luminance);
    const dark=Math.min(...values.map(v=>(v+.05)/.05)),light=Math.min(...values.map(v=>1.05/(v+.05)));
    return dark>=light?"#000000":"#ffffff";
   }
   ctx.save();ctx.beginPath();ctx.roundRect(x,y,ww,hh,radius);ctx.clip();
   if(showSrp)fillPart(x,srpWidth,p.srpMode,p.srpBackground,p.srpGradient);
   fillPart(x+srpWidth,ww-srpWidth,p.promoMode,p.promoBackground,p.promoGradient);ctx.restore();
   if(p.borderWidth>0){ctx.save();ctx.strokeStyle=p.borderColor;ctx.lineWidth=Math.min(p.borderWidth*w/1080,hh/3);const inset=ctx.lineWidth/2;ctx.beginPath();ctx.roundRect(x+inset,y+inset,ww-2*inset,hh-2*inset,Math.max(0,radius-inset));ctx.stroke();ctx.restore();}
   if(showSrp)text(ctx,"SRP: "+fmt(srp),x+9,y+hh*.08,srpWidth-18,hh*.84,Math.min(w*.037,hh*.34)*p.srpSize/100,contrast(p.srpMode,p.srpBackground,p.srpGradient,p.srpText),900,g.font,"flat","center",18,appearance("srp"));
   const amount=over?.promo===undefined?(source.promo===""?null:Number(source.promo)):over.promo.trim()?Number(over.promo):null;
   const price=amount!==null?(d.offer.source_kind==="srp"?"SRP: ":"PROMO PRICE: ")+fmt(amount):d.offer.valid_from?"PRICE AWAITING VERIFICATION":"NO PROMOTION PRICE";
   text(ctx,price,x+srpWidth+10,y+hh*.08,ww-srpWidth-20,hh*.84,Math.min(w*.065,hh*.63)*p.promoSize/100,contrast(p.promoMode,p.promoBackground,p.promoGradient,p.promoText),900,g.font,"flat","center",18,appearance("promo"));
  },
  footer:()=>{
   const [x,y,width,height]=rect("footer");
   const row1=[d.terms,d.freebie].filter(Boolean).join(" • "),row2=[d.branchName,d.contact].filter(Boolean).join(" • ");
   const rowHeight=(height-4)/2;
   if(row1)text(ctx,row1,x+8,y+1,width-16,rowHeight,Math.min(w*.019,rowHeight*.8),g.ink,700,g.font,"flat","center",10,appearance("terms"));
   if(row2)text(ctx,row2,x+8,y+rowHeight+3,width-16,rowHeight,Math.min(w*.023,rowHeight*.8),g.ink,800,g.font,"flat","center",10,appearance("branch"));
  },
 };
 for(const key of g.order??layerKeys){
  if(key==="price"&&g.textEditing?.wordarts===undefined&&g.wordart){text(ctx,g.wordart,w*g.wordartX,h*g.wordartY,w*.19,h*.10,Math.min(w*.034,h*.038),g.wordartColor,900,g.font,"outline");}
  const options=g.layerOptions?.[key];
  if(options?.hidden)continue;
  const [x,y,width,height]=rect(key);
  const cx=x+width/2,cy=y+height/2;
  ctx.save();
  ctx.globalAlpha=options?.opacity??1;
  ctx.translate(cx,cy);
  ctx.rotate((options?.rotation??0)*Math.PI/180);
  ctx.translate(-cx,-cy);
  layers[key]();
  ctx.restore();
 }
 for(const copy of g.copies??[]){
  activeRect=copy.rect;
  ctx.save();layers[copy.source]();ctx.restore();
 }
 activeRect=undefined;
 drawWordarts(ctx,g,w,h);
 if(draftOnly){ctx.save();ctx.translate(w/2,h/2);ctx.rotate(-Math.PI/7);ctx.globalAlpha=.8;ctx.fillStyle="#fff";ctx.font="900 "+Math.round(w*.078)+"px Arial";ctx.textAlign="center";ctx.strokeStyle="#a90000";ctx.lineWidth=6;ctx.strokeText("DRAFT — NOT FOR POSTING",0,0);ctx.fillText("DRAFT — NOT FOR POSTING",0,0);ctx.restore();}
 return c;
}
// Reuse the same editable project and renderer. These are watermarked draft
// thumbnails, never an approved export and never a change to the active canvas.
const previewFormats=[["square","Square"],["story","Story"],["landscape","Landscape"]] as const;
function MultiFormatPreview({draft,disabled=false}:{draft:Draft;disabled?:boolean}){
 const [items,setItems]=useState<{layout:PresetLayout;label:string;src:string;error?:string}[]>([]);
 const [busy,setBusy]=useState(false);
 const generation=useRef(0),lock=useRef(false),latest=useRef(draft);latest.current=draft;
 useEffect(()=>{generation.current++;setItems([]);return()=>{generation.current++;};},[draft]);
 async function generate(){
  if(lock.current||disabled)return;
  const source=latest.current,run=++generation.current;
  lock.current=true;setBusy(true);setItems([]);
  try{
   const next:typeof items=[];
   for(const [layout,label] of previewFormats){
    if(generation.current!==run||latest.current!==source)return;
    let canvas:HTMLCanvasElement|undefined;
    try{
     const [w,h]=layouts[layout],scale=Math.min(1,480/Math.max(w,h));
     canvas=await render({...source,layout},true,scale);
     next.push({layout,label,src:canvas.toDataURL("image/png")});
    }catch(error){next.push({layout,label,src:"",error:error instanceof Error?error.message:"Preview unavailable."});}
    finally{if(canvas){canvas.width=0;canvas.height=0;}}
   }
   if(generation.current===run&&latest.current===source)setItems(next);
  }finally{lock.current=false;setBusy(false);}
 }
 return <section aria-label="Multi-format draft previews"><h3>Multi-format draft previews</h3><p>Compare square (1080 × 1080), story (1080 × 1920) and landscape (1200 × 628) using the same design and product. Previews are watermarked; check layout and text in each format before publishing.</p><button type="button" disabled={busy||disabled} onClick={()=>void generate()}>{busy?"Rendering previews…":"Compare three formats"}</button>
 {items.length>0&&<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(110px,1fr))",gap:8}}>{items.map(item=><figure key={item.layout} style={{margin:0,minWidth:0}}><figcaption><strong>{item.label}</strong> · {layouts[item.layout].join(" × ")}</figcaption>{item.src?<img src={item.src} alt={item.label+" watermarked draft preview"} style={{width:"100%",height:"auto",objectFit:"contain"}}/>:<p role="status">{item.error}</p>}</figure>)}</div>}</section>;
}
type ExportFormat = "png" | "jpg" | "pdf";
async function encode(canvas: HTMLCanvasElement, format: ExportFormat, quality: number, scale: number) {
 if (format === "pdf") {
  const { jsPDF } = await import("jspdf");
  const width = canvas.width / scale * 0.75;
  const height = canvas.height / scale * 0.75;
  const pdf = new jsPDF({
   unit: "pt",
   format: [width, height],
   orientation: width > height ? "landscape" : "portrait",
   compress: true,
  });
  pdf.addImage(canvas.toDataURL("image/png"), "PNG", 0, 0, width, height);
  return pdf.output("blob");
 }
 return new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(Error("Image encoding failed.")),
   format === "jpg" ? "image/jpeg" : "image/png", quality);
 });
}
function download(blob:Blob,name:string){const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
// Local sample rendering uses the real canvas renderer and editor but never creates a session,
// issues approval, calls a backend, or permits unmarked promotional output.
type LocalPostDraft={design:Design;template:Template;layout:PresetLayout;photo:string;original:string;description:string;zoom:number};
function validLocalPost(v:unknown):v is LocalPostDraft {
 const d=v as LocalPostDraft;
 return !!d&&validDesign(d.design)&&Object.hasOwn(templates,d.template)&&Object.hasOwn(layouts,d.layout)&&isLocalDraftImage(d.photo)&&isLocalDraftImage(d.original)&&typeof d.description==="string"&&d.description.length<=100&&Number.isFinite(d.zoom)&&d.zoom>=40&&d.zoom<=160;
}
function MegaPostLocalDemo(){
 const [design,setDesign]=useState<Design>(()=>structuredClone(initialDesign));
 const [template,setTemplate]=useState<Template>("payday"),[layout,setLayout]=useState<PresetLayout>("square");
 const [photo,setPhoto]=useState(""),[original,setOriginal]=useState(""),[preview,setPreview]=useState(""),[zoom,setZoom]=useState(100),[status,setStatus]=useState(""),[busy,setBusy]=useState(false);
 const [description,setDescription]=useState("Sample Home · 1.8 L rice cooker");
 const [demoFooter,setDemoFooter]=useState({branchName:"Fictional demo branch",contact:"",terms:"TEST ONLY · NOT FOR PUBLICATION",freebie:""});
 const localSnapshot=useMemo<LocalPostDraft>(()=>({design,template,layout,photo,original,description,zoom}),[design,template,layout,photo,original,description,zoom]);
 const localDraft=useLocalLabDraft("megapost",localSnapshot,validLocalPost,d=>{setDesign(d.design);setTemplate(d.template);setLayout(d.layout);setPhoto(d.photo);setOriginal(d.original);setDescription(d.description);setZoom(d.zoom);});
 const draft=():Draft=>({id:"r6-demo",offer:{...templateProduct,description,barcode:"DEMO-0006",campaign:"SAMPLE DEMO"},branch:"DEMO",photo,template,layout,caption:"",...demoFooter,design});
 const previewDraftSource=useMemo(()=>draft(),[design,template,layout,photo,description,demoFooter]);
 async function markedCanvas(){
  const canvas=await render(draft(),true);
  const ctx=canvas.getContext("2d");if(!ctx)throw Error("Canvas unavailable.");
  ctx.save();ctx.resetTransform();ctx.fillStyle="#b91c1c";ctx.fillRect(0,canvas.height-54,canvas.width,54);ctx.fillStyle="#fff";ctx.font="bold 24px Arial";ctx.textAlign="center";ctx.fillText("R6 SAMPLE · NOT FOR PUBLICATION",canvas.width/2,canvas.height-18);ctx.restore();return canvas;
 }
 useEffect(()=>{let active=true;const timer=window.setTimeout(()=>{void markedCanvas().then(c=>{if(active){setPreview(c.toDataURL("image/png"));setStatus("");}}).catch(()=>{if(active)setStatus("Preview could not be rendered.");});},70);return()=>{active=false;clearTimeout(timer);};},[design,template,layout,photo,description,demoFooter]);
 async function importPhoto(file?:File){
  if(!file)return;if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>12*1024*1024){setStatus("Select a PNG, JPG or WebP up to 12 MB.");return;}
  setBusy(true);try{const src=await dataURL(file);const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo dimensions exceed the demo limit.");setOriginal(src);setPhoto(src);}catch(e){setStatus(e instanceof Error?e.message:"Photo could not be loaded.");}finally{setBusy(false);}
 }
 async function removeBackground(){if(!original)return;setBusy(true);try{setPhoto(await cleanPhoto(original,8,true));}catch{setStatus("Photo processing failed.");}finally{setBusy(false);}}
 async function download(){setBusy(true);try{const c=await markedCanvas();const a=document.createElement("a");a.download="R6-SAMPLE-MegaPost.png";a.href=c.toDataURL("image/png");a.click();}catch{setStatus("Sample export failed.");}finally{setBusy(false);}}
 const size=layouts[layout];
 return <main className="mp-shell mp-local-shell"><section className="admin-card"><h1>MegaPost Studio · Local sample editor</h1><p><strong>R6 TEST ONLY — no sign-in required.</strong> Uses the actual layer editor and renderer. No active offers, approved pricing, shared assets or publication access.</p><Link href="/studios/megapost/?staging=1">Open authorized staging editor</Link></section>
 <div className="mp-local-layout">
 <aside className="mp-controls mp-local-controls"><LocalRecoveryPanel draft={localDraft}/><label>Template <select value={template} onChange={e=>{const key=e.target.value as Template;setTemplate(key);const p=templates[key];setDesign({...structuredClone(initialDesign),headline:p.label.toUpperCase(),subtitle:p.headline,background:p.background,accent:p.accent});}}>{Object.entries(templates).map(([key,p])=><option key={key} value={key}>{p.label}</option>)}</select></label>
 <label>Canvas <select aria-label="Canvas" value={layout} onChange={e=>setLayout(e.target.value as PresetLayout)}>{Object.entries(layouts).map(([key,dim])=><option key={key} value={key}>{key} · {dim.join(" × ")}</option>)}</select></label>
 <label>Sample description <input maxLength={100} value={description} onChange={e=>setDescription(e.target.value)}/></label>
 <label>Local photo <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e=>void importPhoto(e.target.files?.[0])}/></label>
 <button disabled={busy||!original} onClick={()=>void removeBackground()}>Remove white background</button><button disabled={!original||busy} onClick={()=>setPhoto(original)}>Restore original</button>
 <label>Photo sharpness <select value={design.photoSharpness??42} onChange={e=>setDesign(d=>({...d,photoSharpness:+e.target.value}))}><option value={0}>Off</option><option value={42}>Standard</option><option value={75}>Stronger</option></select></label><small>Improves edge contrast; cannot restore missing image detail.</small>
 <div id="mp-text-controls"/><div id="mp-background-controls"/>
 <button disabled={busy||!preview} onClick={()=>void download()}>Export watermarked sample PNG</button><MultiFormatPreview draft={previewDraftSource} disabled={busy}/><p role="status">{status}</p></aside>
 <Editor source={{...sourceText(draft().offer,true),...demoFooter}} changeFooter={(k,v)=>setDemoFooter(f=>({...f,[k]:v}))} design={design} change={setDesign} preview={preview} ratio={size[0]/size[1]} photoRatio={1} zoom={zoom} setZoom={setZoom} focus={false} openPanel={()=>{}}/>
 </div></main>;
}

export default function MegaPostStudio(){
 const [mode,setMode]=useState<"loading"|"demo"|"staging">("loading");
 useEffect(()=>{setMode(process.env.NEXT_PUBLIC_R6_TEST_MODE==="true"&&new URLSearchParams(location.search).get("staging")!=="1"?"demo":"staging");},[]);
 if(mode==="loading")return <p role="status">Opening MegaPost…</p>;
 return mode==="demo"?<MegaPostLocalDemo/>:<ProtectedMegaPostStudio/>;
}
function ProtectedMegaPostStudio(){
 const [account,setAccount]=useState<Account>(),[checking,setChecking]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [branch,setBranch]=useState(""),[barcode,setBarcode]=useState(""),[offers,setOffers]=useState<ArtworkOffer[]>([]);
 const [selected,setSelected]=useState(""),[contact,setContact]=useState(""),[branchName,setBranchName]=useState("");
 const [template,setTemplate]=useState<Template>("payday"),[layout,setLayout]=useState<Layout>("square"),[photo,setPhoto]=useState(""),[freebie,setFreebie]=useState(""),[terms,setTerms]=useState("Subject to product availability and applicable promotion terms.");

 const [customSize,setCustomSize]=useState<CanvasSize>(defaultCustomSize);
 const [exportName,setExportName]=useState("");
 const [confirmed,setConfirmed]=useState(false),[queue,setQueue]=useState<Draft[]>([]),[preview,setPreview]=useState(""),[previewCaption,setPreviewCaption]=useState(""),[format,setFormat]=useState<ExportFormat>("png");
 const [gridIds,setGridIds]=useState<string[]>([]),[gridPreview,setGridPreview]=useState<{key:string;src:string}>();
 const [exportScale,setExportScale]=useState(1),[jpegQuality,setJpegQuality]=useState(94);
 const [contextOpen,setContextOpen]=useState(true),[focus,setFocus]=useState(false),[trayOpen,setTrayOpen]=useState(true);
 const [slides,setSlides]=useState<Slide[]>([]),[activeSlide,setActiveSlide]=useState(0);
 const [pendingSlide,setPendingSlide]=useState<SavedProject>(),pendingSlideRef=useRef<SavedProject|undefined>(undefined);
 const [removedSlide,setRemovedSlide]=useState<{slide:Slide;index:number}>();
 const templateDialog=useRef<HTMLDialogElement>(null);
 const [zoom,setZoom]=useState(100),[templateSearch,setTemplateSearch]=useState("");
 const trayScroll=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(window.matchMedia("(max-width: 850px)").matches)setContextOpen(false);},[]);
 const openPanel=(name:StudioMenu)=>{if(name==="Templates"){setTemplateSearch("");templateDialog.current?.showModal();return;}setPanel(name);setContextOpen(true);setFocus(false);};
 const lock=useRef(false),session=useRef("");
 const [gapMode,setGapMode]=useState(false),[gapUndo,setGapUndo]=useState<string[]>([]),[outlineMode,setOutlineMode]=useState(false),[outlinePoints,setOutlinePoints]=useState<OutlinePoint[]>([]),[protectWhite,setProtectWhite]=useState(true);
 const [design,setDesign]=useState<Design>(()=>structuredClone(initialDesign)),[original,setOriginal]=useState(""),[autoRemove,setAutoRemove]=useState(true),[tolerance,setTolerance]=useState(8),[sidebar,setSidebar]=useState(true),[panel,setPanel]=useState<StudioMenu>("Product Lookup"),[captionLang,setCaptionLang]=useState("Taglish"),[livePreview,setLivePreview]=useState("");
 const [photoInfo,setPhotoInfo]=useState<{ratio:number;status:"clean"|"review";width:number;height:number}>();
 useEffect(()=>{let current=true;setPhotoInfo(undefined);if(!photo)return;void image(photo).then(img=>{const c=document.createElement("canvas"),f=Math.min(1,640/Math.max(img.naturalWidth,img.naturalHeight));c.width=Math.max(1,Math.round(img.naturalWidth*f));c.height=Math.max(1,Math.round(img.naturalHeight*f));const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)return;ctx.drawImage(img,0,0,c.width,c.height);const b=visiblePhotoBounds(img);if(current)setPhotoInfo({ratio:b.w/b.h,status:cutoutStatus(ctx.getImageData(0,0,c.width,c.height).data,c.width,c.height),width:img.naturalWidth,height:img.naturalHeight});}).catch(()=>{});return()=>{current=false;};},[photo]);
 const [library,setLibrary]=useState<SharedPhotoResult>(),[librarySelection,setLibrarySelection]=useState("");
 const [libraryConfirmed,setLibraryConfirmed]=useState(false);
 function resetLibrary(){setLibrary(undefined);setLibrarySelection("");setLibraryConfirmed(false);setSitePhotos([]);setSiteSelected("");setSiteConfirmed(false);setSharedPhotos([]);setSharedSelection("");setSharedConfirmed(false);setImageSource("");}
 useEffect(()=>{
  if(!enabled){setChecking(false);return;}let active=true;session.current=getPtgAppSessionId();
  void invokePtgAuth("session").then(r=>{if(active&&allowed(r.account)){setAccount(r.account);const code=r.account?.branchCode??"";const footer=branchFooter(code,r.account?.branchName??"");setBranch(code);setBranchName(footer.name);setContact(footer.contact);}else if(active)setMessage("Studio access requires an active Team Leader or higher account.");}).catch(()=>{if(active)setMessage("Sign in to PTG to open MegaPost.");}).finally(()=>{if(active)setChecking(false);});
  return()=>{active=false;};
 },[]);
 useEffect(()=>{
  if(!account)return;
  const check=()=>{if(session.current!==getPtgAppSessionId()){setAccount(undefined);setMessage("Your sign-in changed. Sign in again to continue.");}};
  window.addEventListener("storage",check);window.addEventListener("focus",check);
  const timer=window.setInterval(check,1000);
  return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);window.clearInterval(timer);};
 },[account]);
 const [promotionScope,setPromotionScope]=useState<PromotionScope>("active");
 const [lookupMode,setLookupMode]=useState<"barcode"|"catalog"|"advanced">("barcode");
 const [catalogField,setCatalogField]=useState<"brand"|"description"|"category"|"sub_category">("category");
 const [memoFilter,setMemoFilter]=useState("");
 const [catalogQuery,setCatalogQuery]=useState(""),[catalogProducts,setCatalogProducts]=useState<CatalogProduct[]>([]);
 const [branchOptions,setBranchOptions]=useState<{branch_code:string;branch_name:string}[]>([]);
 const [branchListError,setBranchListError]=useState(false);
 const [brandLogos,setBrandLogos]=useState<Record<string,{url:string}>>({});
 const [templatePreviews,setTemplatePreviews]=useState<Partial<Record<Template,string>>>({});
 const [historical,setHistorical]=useState<ArtworkOffer>();
 useEffect(()=>{setGapUndo([]);setGapMode(false);setOutlineMode(false);setOutlinePoints([]);},[original]);
 const offer=offers.find(o=>o.offer_id===selected)??historical;
 const normalizedBrand=offer?.brand?.toUpperCase().replace(/[^A-Z0-9]/g,"")||offer?.description?.toUpperCase().match(/^[A-Z0-9]+/)?.[0]||"";
 const logoKey=["TMAMA","TOUGHMAM"].includes(normalizedBrand)?"TOUGHMAMA":normalizedBrand;
 const brandLogo=brandLogos["aircon:"+logoKey]?.url;
 const [photoURL,setPhotoURL]=useState(""),[savedHint,setSavedHint]=useState(""),[photoModel,setPhotoModel]=useState(""),[sitePhotos,setSitePhotos]=useState<OfficialPhoto[]>([]),[siteSelected,setSiteSelected]=useState(""),[siteConfirmed,setSiteConfirmed]=useState(false);
 const draftScope=account&&branch?account.username+"::"+branch.trim():"";
 const [recoveredScope,setRecoveredScope]=useState("");
 const [blockedRecoveryScope,setBlockedRecoveryScope]=useState("");
 const recoveryBlocked=useRef(new Set<string>());
 const autoRecoverScope=draftScope;
 const leaving=useRef(false),draftGeneration=useRef(0);
 const [projectTitle,setProjectTitle]=useState(""),[cloudProjects,setCloudProjects]=useState<CloudProject[]>([]),[cloudCurrent,setCloudCurrent]=useState<CloudProject>(),[cloudSelection,setCloudSelection]=useState(""),[sharedPhotos,setSharedPhotos]=useState<CloudPhoto[]>([]),[sharedSelection,setSharedSelection]=useState(""),[sharedConfirmed,setSharedConfirmed]=useState(false),[imageSource,setImageSource]=useState("");
 function snapshot():SavedProject{return {version:1,branch:branch.trim(),barcode,offerId:selected,branchName,contact,photo,original,template,layout,customSize,terms,freebie,design,captionLang,...(historical?.offer_id==="catalog-only"?{catalogLabel:historical.description,catalogBrand:historical.brand??""}:{})};}
 function captureSlide():Slide{
  let thumbnail:string|undefined;
  const source=document.querySelector<HTMLImageElement>(".mp-board>img");
  if(source?.complete&&source.naturalWidth){try{const c=document.createElement("canvas");const f=Math.min(1,160/Math.max(source.naturalWidth,source.naturalHeight));c.width=Math.max(1,Math.round(source.naturalWidth*f));c.height=Math.max(1,Math.round(source.naturalHeight*f));c.getContext("2d")?.drawImage(source,0,0,c.width,c.height);thumbnail=c.toDataURL("image/png");}catch{}}
  return {project:snapshot(),thumbnail,label:offer?.product_description||offer?.description||templates[template].label,...(pendingSlideRef.current?{}:{cachedOffers:offers,cachedHistorical:historical,cachedScope:promotionScope})};
 }
 function currentDeck(){const deck=[...slides];deck[activeSlide]=captureSlide();return deck;}
 function localSnapshot():SavedProject{return {...snapshot(),slides:currentDeck().map(({project,thumbnail,label})=>({project,thumbnail,label})),activeSlide,localUi:{title:projectTitle,panel,zoom,format,scale:exportScale,quality:jpegQuality}};}
 function validateProject(p:SavedProject,allowBlank=false){if(!p||p.version!==1||p.branch!==branch.trim()||!validDesign(p.design)||!(p.layout==="custom"?isCustomSize(p.customSize):Object.hasOwn(layouts,p.layout))||!Object.hasOwn(templates,p.template)||!["Taglish","English","Filipino"].includes(p.captionLang)||typeof p.barcode!=="string"||p.barcode.length>80||typeof p.offerId!=="string"||(!allowBlank&&(!p.barcode||!p.offerId))||(!!p.offerId&&!p.barcode)||![p.photo,p.original].every(v=>typeof v==="string"&&v.length<25*1024*1024&&(!v||/^data:image\/(png|jpeg|webp);base64,/.test(v)))||![p.branchName,p.contact,p.terms,p.freebie].every(v=>typeof v==="string"&&v.length<=200))throw Error("Invalid project or different branch.");}
 useEffect(()=>{
  if(!draftScope||(!offer&&!slides.length)||!validDesign(design)||recoveryBlocked.current.has(draftScope)||(autoRecoverScope&&recoveredScope!==autoRecoverScope))return;
  let current=true;const generation=draftGeneration.current;
  const timer=window.setTimeout(()=>{
   if(generation!==draftGeneration.current||session.current!==getPtgAppSessionId()||recoveryBlocked.current.has(draftScope))return;
   setSavedHint("Saving on this device…");
   void writeLocalProject(draftScope,localSnapshot()).then(()=>{if(current)setSavedHint("Auto-saved on this device");}).catch(()=>{if(current)setSavedHint("Auto-save failed. Save a backup.");});
  },300);
  return()=>{current=false;window.clearTimeout(timer);};
 },[draftScope,autoRecoverScope,recoveredScope,blockedRecoveryScope,barcode,offer,selected,photo,original,design,template,layout,customSize,branchName,contact,terms,freebie,captionLang,projectTitle,panel,zoom,format,exportScale,jpegQuality,slides,activeSlide]);
 useEffect(()=>{
  if(!account)return;
  let current=true;
  void requestPtgLogos("GET").then(response=>response.ok?response.json():null).then(result=>{
   if(current&&result?.ok&&result.logos)setBrandLogos(result.logos);
  }).catch(()=>{});
  return()=>{current=false;};
 },[account]);
 useEffect(()=>{
  if(account?.role!=="SYSTEM_ADMIN"||account.branchCode)return;
  const controller=new AbortController();
  void invokePtgData("ptg-memos",{action:"registry-branches"},controller.signal).then(result=>{
   if(controller.signal.aborted)return;
   if(!Array.isArray(result.branches)||!result.branches.length){setBranchListError(true);return;}
   setBranchOptions(result.branches as {branch_code:string;branch_name:string}[]);
  }).catch(()=>{if(!controller.signal.aborted)setBranchListError(true);});
  return()=>controller.abort();
 },[account]);
 useEffect(()=>{
  if(!account)return;
  let current=true;
  const timer=window.setTimeout(()=>{void render({id:"draft",brandLogo,offer:offer??templateProduct,branch,branchName,contact,photo,template,layout,customSize,caption:"",terms,freebie,design},!(offer&&!historical&&selectedArtworkPrice(offer,philippineToday())!==null&&confirmed&&photo&&branchName.trim()&&terms.trim()&&canShowRequiredLayers(design))).then(c=>{if(current)setLivePreview(c.toDataURL("image/png"));}).catch(()=>{if(current)setLivePreview("");});},180);
  return()=>{current=false;window.clearTimeout(timer);};
 },[account,offer,historical,confirmed,brandLogo,branch,branchName,contact,photo,template,layout,customSize,terms,freebie,design]);
 useEffect(()=>{
  if(!account)return;
  let current=true;
  void Promise.allSettled(Object.entries(templates).map(async ([name,preset])=>{
   const design={...initialDesign,headline:preset.label.toUpperCase(),subtitle:preset.headline,background:preset.background,accent:preset.accent};
   const canvas=await render({id:"template",offer:templateProduct,branch:"",branchName:"",contact:"",photo:"",template:name as Template,layout:"square",caption:"",terms:"",freebie:"",design},true,.15);
   return [name,canvas.toDataURL()] as const;
  })).then(results=>{if(current)setTemplatePreviews(Object.fromEntries(results.flatMap(result=>result.status==="fulfilled"?[result.value]:[])));});
  return()=>{current=false;};
 },[account]);
 const invalidate=()=>{setSavedHint("Unsaved changes");setConfirmed(false);setPreview("");setPreviewCaption("");};
 const checkAccount=async()=>{const response=await invokePtgAuth("session");if(!account||!allowed(response.account)||response.account?.username!==account.username||response.account?.role!==account.role||response.account?.branchCode!==account.branchCode||session.current!==getPtgAppSessionId())throw Error("Studio authorization changed. Reopen the workspace.");};
 async function candidates(code:string,branchCode:string,scope:PromotionScope|"all"="active"){
  const input=code.trim();
  const variants=/^\d+$/.test(input)?[...new Set([input,input.replace(/^0+(?=\d)/,""),input.padStart(8,"0")])]:[input];
  const results=new Map<string,ArtworkOffer>();
  for(const candidate of variants){
   const data=await invokePtgData("ptg-products",{action:"megapost-candidates",barcode:candidate,branchCode,...(scope==="active"?{}:{scope})},AbortSignal.timeout(20000));
   if(!Array.isArray(data.offers)||data.preview!==true||data.branchCode!==branchCode)throw Error("Registry branch or approval could not be verified.");
   for(const row of data.offers as ArtworkOffer[])results.set(row.offer_id,row);
   if(results.size)break;
  }
  return [...results.values()];
 }
 async function task(fn:()=>Promise<void>){
  if(lock.current)return;
  pendingSlideRef.current=undefined;setPendingSlide(undefined);lock.current=true;setBusy(true);setMessage("");
  try{await checkAccount();await fn();}catch(e){setMessage(e instanceof Error?e.message:"MegaPost operation failed.");}finally{lock.current=false;setBusy(false);}
 }
 async function retrieveProject(p?:SavedProject,restoreLocalUi=false,slideSwitch=false){
  let restored=false;
  await task(async()=>{
   const v=p??await projectAccess(draftScope);
   if(!v)throw Error("No saved project for this branch and account.");
   validateProject(v,restoreLocalUi||slideSwitch||Array.isArray(v.slides));
   const deck=!slideSwitch&&Array.isArray(v.slides)&&v.slides.length>0&&v.slides.length<=20?v.slides.map(s=>({project:s.project,thumbnail:typeof s.thumbnail==="string"&&s.thumbnail.length<250000&&s.thumbnail.startsWith("data:image/png;base64,")?s.thumbnail:undefined,label:typeof s.label==="string"?s.label.slice(0,300):undefined})):undefined;
   if(deck){for(const s of deck){if(!s?.project)throw Error("Invalid slide.");validateProject(s.project,true);}if(!Number.isInteger(v.activeSlide)||v.activeSlide!<0||v.activeSlide!>=deck.length)throw Error("Invalid selected slide.");}
   const rows=v.offerId&&v.barcode?await candidates(v.barcode,v.branch,v.offerId.startsWith("srp:")?"regular":"all").catch(error=>{if(!restoreLocalUi&&!slideSwitch)throw error;return [] as ArtworkOffer[];}):[];
   if(session.current!==getPtgAppSessionId())throw Error("Session changed during project recovery.");
   const active=rows.some(o=>o.offer_id===v.offerId);
   setPromotionScope(v.offerId.startsWith("srp:")?"regular":"active");
   if(v.photo)await image(v.photo);
   if(session.current!==getPtgAppSessionId())throw Error("Session changed during project recovery.");
   setHistorical(active||!v.offerId?undefined:{
    offer_id:v.offerId,memo_id:"",barcode:v.barcode,description:v.offerId==="catalog-only"&&typeof v.catalogLabel==="string"?v.catalogLabel.slice(0,300):"Saved product "+v.barcode,brand:v.offerId==="catalog-only"&&typeof v.catalogBrand==="string"?v.catalogBrand.slice(0,100):undefined,
    campaign:"",valid_from:"",valid_to:"",source_file:"Original offer unavailable",
    source_page:0,price_conflict:false,approval_id:null,advertised_price:null,
   });
   setBarcode(v.barcode);setOffers(rows);setSelected(v.offerId);setPhotoModel(rows.find(o=>o.offer_id===v.offerId)?.description??(typeof v.catalogLabel==="string"?v.catalogLabel.slice(0,100):""));setBranchName(v.branchName);
   setContact(v.contact);setPhoto(v.photo);setOriginal(v.original);setTemplate(v.template);setLayout(v.layout);setCustomSize(isCustomSize(v.customSize)?v.customSize:defaultCustomSize);
   setTerms(v.terms);setFreebie(v.freebie);setDesign(v.design);setCaptionLang(v.captionLang);
   invalidate();resetLibrary();
   if(!slideSwitch){setSlides(deck??[]);setActiveSlide(deck?v.activeSlide!:0);setRemovedSlide(undefined);}
   if(restoreLocalUi&&v.localUi){
    const ui=v.localUi;
    if(typeof ui.title==="string")setProjectTitle(ui.title.slice(0,100));
    if(ui.panel!=="Templates"&&studioMenus.some(([name])=>name===ui.panel))setPanel(ui.panel);
    if(Number.isFinite(ui.zoom)&&ui.zoom>=25&&ui.zoom<=200)setZoom(ui.zoom);
    if(["png","jpg","pdf"].includes(ui.format))setFormat(ui.format);
    if([1,2,3].includes(ui.scale))setExportScale(ui.scale);
    if(Number.isFinite(ui.quality)&&ui.quality>=10&&ui.quality<=100)setJpegQuality(ui.quality);
   }
   setMessage(!v.offerId?"Blank slide ready.":active?"Project restored. Review the current offer and reconfirm before export.":"Historical project restored as a draft. Choose a current offer for this barcode before exporting.");
   restored=true;
   if(!p&&!slideSwitch&&draftScope){recoveryBlocked.current.delete(draftScope);setBlockedRecoveryScope("");setSavedHint("Previous local project recovered. Reconfirm the offer before export.");}
  });
  return restored;
 }
 // Restore the local draft only after the signed-in account and its assigned
 // branch are known. Existing retrieval revalidates prices and clears approval.
 useEffect(()=>{
  if(!autoRecoverScope)return;
  let active=true;
  void (async()=>{
   try{
    const saved=await projectAccess(autoRecoverScope);
    if(!active||session.current!==getPtgAppSessionId())return;
    if(saved){
     if(!await retrieveProject(saved,true))throw Error("Saved local project could not be restored.");
     if(active)setSavedHint("Previous local project recovered. Reconfirm the offer before export.");
    }
    if(active){recoveryBlocked.current.delete(autoRecoverScope);setBlockedRecoveryScope("");}
   }catch{
    if(active){recoveryBlocked.current.add(autoRecoverScope);setBlockedRecoveryScope(autoRecoverScope);setSavedHint("Local recovery failed. Original draft preserved; local saves are blocked. Use Projects to retry retrieval or download a backup of current edits.");}
   }
   finally{if(active)setRecoveredScope(autoRecoverScope);}
  })();
  return()=>{active=false;};
  // Recovery intentionally runs on scope change, not on every editor render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[autoRecoverScope]);

 function fallbackOffer(v:SavedProject):ArtworkOffer|undefined{
  return v.offerId?{...templateProduct,offer_id:v.offerId,barcode:v.barcode,description:v.catalogLabel||"Saved product "+v.barcode,brand:v.catalogBrand,source_file:"Original offer unavailable"}:undefined;
 }
 function restoreSlideView(slide:Slide){
  const v=slide.project;
  validateProject(v,true);
  if(session.current!==getPtgAppSessionId())throw Error("Session changed. Sign in again.");
  pendingSlideRef.current=undefined;setPendingSlide(undefined);
  const rows=slide.cachedOffers??[],active=rows.some(o=>o.offer_id===v.offerId);
  const old=active?undefined:slide.cachedHistorical??fallbackOffer(v);
  setBarcode(v.barcode);setOffers(rows);setSelected(v.offerId);setHistorical(old);
  setPromotionScope(slide.cachedScope??(v.offerId.startsWith("srp:")?"regular":"active"));
  setPhotoModel(rows.find(o=>o.offer_id===v.offerId)?.description??v.catalogLabel??"");setBranchName(v.branchName);
  setContact(v.contact);setPhoto(v.photo);setOriginal(v.original);setTemplate(v.template);setLayout(v.layout);setCustomSize(isCustomSize(v.customSize)?v.customSize:defaultCustomSize);
  setTerms(v.terms);setFreebie(v.freebie);setDesign(v.design);setCaptionLang(v.captionLang);
  setLivePreview(slide.thumbnail??v.design.backgroundArtwork??"");invalidate();resetLibrary();setCloudCurrent(undefined);setCloudSelection("");setExportName("");
  if(v.offerId&&slide.cachedOffers===undefined&&v.offerId!=="catalog-only"){
   pendingSlideRef.current=v;setPendingSlide(v);setMessage("Slide opened. Checking saved promotion information…");
  }else setMessage(!v.offerId?"Blank slide ready.":active?"Project restored. Review the current offer and reconfirm before export.":"Historical project restored as a draft. Choose a current offer for this barcode before exporting.");
 }
 // Only a previously saved slide without a session cache needs a network lookup.
 // The editor and photo are displayed immediately. Export always verifies the live offer.
 useEffect(()=>{
  const v=pendingSlide;if(!v||pendingSlideRef.current!==v)return;
  if(v.barcode!==barcode||v.offerId!==selected||v.branch!==branch||!account){pendingSlideRef.current=undefined;setPendingSlide(undefined);return;}
  let current=true;const valid=()=>current&&pendingSlideRef.current===v&&session.current===getPtgAppSessionId();
  void candidates(v.barcode,v.branch,v.offerId.startsWith("srp:")?"regular":"all").then(rows=>{
   if(!valid())return;
   const active=rows.find(o=>o.offer_id===v.offerId);
   setOffers(rows);setHistorical(active?undefined:fallbackOffer(v));if(active)setPhotoModel(active.description);
   pendingSlideRef.current=undefined;setPendingSlide(undefined);
   setMessage(active?"Project restored. Review the current offer and reconfirm before export.":"Historical project restored as a draft. Choose a current offer for this barcode before exporting.");
  }).catch(()=>{if(valid()){pendingSlideRef.current=undefined;setPendingSlide(undefined);setMessage("Slide opened. Promotion could not be refreshed. Find the current offer before exporting.");}});
  return()=>{current=false;};
 },[pendingSlide,barcode,selected,branch,account]);
 function selectSlide(index:number){
  if(busy||lock.current||index===activeSlide||index<0||index>=slides.length)return;
  try{const deck=currentDeck();restoreSlideView(deck[index]);setSlides(deck);setActiveSlide(index);}catch(e){setMessage(e instanceof Error?e.message:"Slide could not be opened.");}
 }
 function addSlide(duplicate=false){
  if(busy||lock.current||!branch.trim()||Math.max(1,slides.length)>=20)return;
  const deck=currentDeck(),current=deck[activeSlide];
  const blank:SavedProject={...current.project,barcode:"",offerId:"",catalogLabel:undefined,catalogBrand:undefined,photo:"",original:"",freebie:"",terms:"Subject to product availability and applicable promotion terms.",design:structuredClone({...current.project.design,textEditing:{...current.project.design.textEditing,offer:undefined}})};
  const next=duplicate?{...current,project:structuredClone(current.project)}:{project:blank,label:templates[template].label,cachedOffers:[]};
  pendingSlideRef.current=undefined;setPendingSlide(undefined);setRemovedSlide(undefined);
  deck.push(next);setSlides(deck);setActiveSlide(deck.length-1);
  setCloudCurrent(undefined);setCloudSelection("");setExportName("");resetLibrary();invalidate();
  if(!duplicate){setBarcode("");setOffers([]);setSelected("");setHistorical(undefined);setPhotoModel("");setPhoto("");setOriginal("");setFreebie("");setTerms(blank.terms);setDesign(blank.design);setPanel("Product Lookup");}
  setMessage(duplicate?"Slide duplicated. Reconfirm the offer before export.":"New slide ready. Select a product or template.");
 }
 function removeSlide(index:number){
  if(busy||lock.current||slides.length<2||index<0||index>=slides.length)return;
  try{
   const deck=currentDeck(),removed=deck[index];deck.splice(index,1);
   const next=index===activeSlide?Math.min(index,deck.length-1):activeSlide-(index<activeSlide?1:0);
   if(index===activeSlide)restoreSlideView(deck[next]);
   else setMessage("Slide "+(index+1)+" deleted.");
   setSlides(deck);setActiveSlide(next);setRemovedSlide({slide:removed,index});
  }catch(e){setMessage(e instanceof Error?e.message:"Slide could not be deleted.");}
 }
 function undoRemoveSlide(){
  if(!removedSlide||busy||lock.current||slides.length>=20)return;
  const deck=currentDeck(),index=Math.min(removedSlide.index,deck.length);
  deck.splice(index,0,removedSlide.slide);setSlides(deck);setActiveSlide(activeSlide+(index<=activeSlide?1:0));setRemovedSlide(undefined);setMessage("Deleted slide restored.");
 }
 async function newProject(){
  if(busy||lock.current)return;
  if(recoveryBlocked.current.has(draftScope)){setMessage("Local recovery is unresolved. Original draft preserved. Retry retrieval from Projects before starting a new project.");return;}
  if((offer||photo||projectTitle.trim()||queue.length||slides.length>1)&&!window.confirm("Start a new project and discard the current local draft? Saved cloud projects are kept."))return;
  lock.current=true;setBusy(true);draftGeneration.current++;
  try{
   if(draftScope)await writeLocalProject(draftScope,null);
   setBarcode("");setOffers([]);setSelected("");setHistorical(undefined);
   setPhoto("");setOriginal("");setFreebie("");setTerms("Subject to product availability and applicable promotion terms.");
   setTemplate("payday");setLayout("square");setCustomSize(defaultCustomSize);setDesign(structuredClone(initialDesign));
   setProjectTitle("");setCloudCurrent(undefined);setCloudSelection("");setExportName("");
   setSlides([]);setActiveSlide(0);setRemovedSlide(undefined);pendingSlideRef.current=undefined;setPendingSlide(undefined);setQueue([]);setGridIds([]);setGridPreview(undefined);setCaptionLang("Taglish");resetLibrary();invalidate();
   setPanel("Product Lookup");setSavedHint("New project");setMessage("New project started.");
  }catch{setMessage("Could not clear the local draft. Your project was kept.");}
  finally{lock.current=false;setBusy(false);}
 }
 async function persistBeforeLeaving(){
  if(!draftScope||(!offer&&!slides.length)||!validDesign(design))return true;
  try{
   if(session.current!==getPtgAppSessionId())return window.confirm("Your session changed. Current edits cannot be saved. Leave MegaPost anyway?");
   if(recoveryBlocked.current.has(draftScope))throw Error("Original local draft is protected.");
   await writeLocalProject(draftScope,localSnapshot());
   return true;
  }catch{return window.confirm("Your current project could not be saved. Leave MegaPost anyway?");}
 }
 async function saveBeforeNavigation(event:MouseEvent<HTMLAnchorElement>){
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const destination=event.currentTarget.href;
  if(destination===window.location.href){event.preventDefault();return;}
  if(!draftScope||(!offer&&!slides.length)||!validDesign(design))return;
  event.preventDefault();
  if(leaving.current)return;
  leaving.current=true;
  if(!await persistBeforeLeaving()){leaving.current=false;return;}
  window.location.assign(destination);
 }
 async function loadBackup(file:File|undefined){if(!file)return;try{if(file.size>50*1024*1024)throw Error("Backup exceeds safe size.");await retrieveProject(JSON.parse(await file.text()));}catch(e){setMessage(e instanceof Error?e.message:"Invalid project backup.");}}
 async function resources(action:string,operation:string,fields:Record<string,unknown>={}){const data=await invokePtgData("ptg-products",{action,operation,branchCode:branch.trim(),...fields},AbortSignal.timeout(30000));return data.result;}
 async function compressed(src:string,max=1400){if(!src)return "";const im=await image(src),c=document.createElement("canvas"),factor=Math.min(1,max/Math.max(im.naturalWidth,im.naturalHeight));c.width=Math.max(1,Math.round(im.naturalWidth*factor));c.height=Math.max(1,Math.round(im.naturalHeight*factor));const ctx=c.getContext("2d");if(!ctx)throw Error("Canvas unavailable.");ctx.drawImage(im,0,0,c.width,c.height);return c.toDataURL("image/webp",.9);}
 async function refreshProjects(){await task(async()=>{const list=await resources("megapost-project","list");if(!Array.isArray(list))throw Error("Project list unavailable.");setCloudProjects(list as CloudProject[]);setMessage("Branch projects loaded.");});}
 async function saveCloud(duplicate=false){await task(async()=>{if(!offer||!projectTitle.trim())throw Error("Select a source offer and enter a project name.");const v=snapshot(),d={...v,photo:await compressed(v.photo),original:await compressed(v.original)};const current=duplicate?undefined:cloudCurrent;if(current&&!current.can_edit)throw Error("This project is read-only. Duplicate it instead.");const result=await resources("megapost-project","save",{id:current?.id??null,revision:current?.revision??null,title:projectTitle.trim(),document:d}) as CloudProject;setCloudCurrent(result);setCloudSelection(result.id);const list=await resources("megapost-project","list");if(Array.isArray(list))setCloudProjects(list as CloudProject[]);setMessage("Saved in your branch cloud workspace.");});}
 async function deleteCloud(){if(!cloudCurrent?.can_edit||!window.confirm("Delete this saved branch project? The local draft will remain."))return;await task(async()=>{await resources("megapost-project","delete",{id:cloudCurrent.id,revision:cloudCurrent.revision});setCloudCurrent(undefined);setCloudSelection("");const list=await resources("megapost-project","list");if(Array.isArray(list))setCloudProjects(list as CloudProject[]);setMessage("Saved cloud project removed.");});}
 async function openCloud(id=cloudSelection){if(!id)return;try{await checkAccount();const p=await resources("megapost-project","get",{id}) as CloudProject&{document:SavedProject};if(!p.document)throw Error("Project unavailable.");if(await retrieveProject(p.document)){setCloudCurrent(p);setProjectTitle(p.title);}}catch(e){setMessage(e instanceof Error?e.message:"Project unavailable.");}}
 async function listShared(){if(!offer)return;await task(async()=>{const v=await resources("megapost-shared-photo","list",{barcode:offer.barcode});if(!Array.isArray(v))throw Error("Shared photo list unavailable.");setSharedPhotos(v as CloudPhoto[]);setSharedSelection("");setSharedConfirmed(false);setMessage(v.length?"Select a verified shared photo.":"No shared photo yet. Add an exact product photo.");});}
 async function useShared(){if(!offer||!sharedConfirmed||!sharedSelection)return;await task(async()=>{const v=await resources("megapost-shared-photo","get",{barcode:offer.barcode,id:sharedSelection}) as {original:string;cutout:string;source:string};await Promise.all([image(v.original),image(v.cutout)]);setOriginal(v.original);setPhoto(autoRemove?await cleanPhoto(v.original,tolerance,protectWhite):v.original);setImageSource(v.source||"");invalidate();});}
 async function sharePhoto(){if(!offer||!photo||!original||!sharedConfirmed)return;await task(async()=>{await resources("megapost-shared-photo","save",{barcode:offer.barcode,description:offer.description,original:await compressed(original),cutout:await compressed(photo),source:imageSource});setMessage("Verified product photo saved to the company-wide MegaPost library.");setSharedConfirmed(false);});}
 async function officialSearch(){if(!offer)return;await task(async()=>{
  setSitePhotos([]);setSiteSelected("");setSiteConfirmed(false);
  const response=await storeCatalog({mode:"photos",sku:offer.barcode,model:photoModel.trim().slice(0,100)});
  if(!response.headers.get("content-type")?.toLowerCase().startsWith("application/json"))throw Error("Invalid official catalog response.");
  const raw=await response.text();if(raw.length>1048576)throw Error("Catalog response too large.");
  const payload=JSON.parse(raw);if(!Array.isArray(payload.photos))throw Error("Official catalog response unavailable.");
  const rows:OfficialPhoto[]=payload.photos.slice(0,12).flatMap((p:Record<string,unknown>)=>{const original=officialURL(p.original,"/wp-content/uploads/"),source=officialURL(p.source,"/product/");return original&&source?[{title:String(p.title??"").slice(0,300),barcode:String(p.sku??"").slice(0,100),match:p.match==="barcode"?"barcode":"model",source,original,preview:officialURL(p.preview,"/wp-content/uploads/")??original}]:[];});
  setSitePhotos(rows);setMessage(rows.length?"Choose the exact product photo and confirm the model.":"No official photo match. Enter the exact model number and retry, or upload the photo.");
 });}
 async function importURL(raw=photoURL){await task(async()=>{
  const url=officialURL(raw,"/wp-content/uploads/");if(!url)throw Error("Choose an official 1st Megasaver image.");
  const response=await storeCatalog({mode:"image",url});
  const mime=(response.headers.get("content-type")??"").split(";")[0].toLowerCase();
  if(!["image/png","image/jpeg","image/webp"].includes(mime))throw Error("Unsupported catalog photo.");
  if(Number(response.headers.get("content-length")??0)>20*1024*1024)throw Error("Photo exceeds 20 MB.");
  const blob=await response.blob();if(blob.size>20*1024*1024)throw Error("Photo exceeds 20 MB.");
  const src=await dataURL(blob);const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Image exceeds 30 megapixels.");
  const next=autoRemove?await cleanPhoto(src,tolerance,protectWhite):src;
  setOriginal(src);setPhoto(next);setImageSource(url);invalidate();setMessage("Official image loaded. Confirm the exact product before export.");
 });}
 async function lookup(code=barcode.trim()){
  if(!code||!branch.trim())return;
  await task(async()=>{
   if(!historical||code!==historical.barcode){
    setHistorical(undefined);setOffers([]);setSelected("");setPhoto("");setOriginal("");
    setCloudCurrent(undefined);setCloudSelection("");resetLibrary();
   }
   setBarcode(code);setMemoFilter("");invalidate();
   const rows=await candidates(code,branch.trim(),promotionScope);
   setOffers(rows);
   if(historical&&rows.some(row=>row.offer_id===historical.offer_id))setHistorical(undefined);
   if(rows.length){setMessage(promotionScope==="regular"?"Choose the verified Product SRP.":promotionScope==="active"?"Choose the applicable PTG promotion and confirm the memo terms before export.":"Choose a memo to prepare a draft. Export remains restricted to currently valid promotions.");return;}
   const catalog=await invokePtgData("ptg-products",{action:"master-search",q:code,field:"barcode",exact:true},AbortSignal.timeout(20000));
   const product=Array.isArray(catalog.products)?(catalog.products as CatalogProduct[]).find(item=>item.barcode===code):undefined;
   if(!product){setMessage("No catalog record or active promotion matches this barcode.");return;}
   setHistorical({...templateProduct,offer_id:"catalog-only",barcode:product.barcode,description:product.description,brand:product.brand??"",source_file:"PTG product catalog"});
   setSelected("catalog-only");setPhotoModel(product.description);
   setMessage("Product found in the PTG catalog. No "+promotionScope+" registry offer for this branch and barcode. Try another promotion period or check the imported memo in Data Desk.");
  });
 }
 async function searchCatalog(){
  const q=catalogQuery.trim();
  if(q.length<2)return;
  await task(async()=>{
   setCatalogProducts([]);
   const result=await invokePtgData("ptg-products",{action:"master-search",q,...(lookupMode==="advanced"?{field:catalogField}:{})},AbortSignal.timeout(20000));
   if(!Array.isArray(result.products))throw Error("The product catalog returned an invalid response.");
   setCatalogProducts(result.products as CatalogProduct[]);
   if(!result.products.length)setMessage("No catalog products match this search.");
  });
 }
 async function authorizeAdvertising(fields:FormData){
  if(account?.role!=="SYSTEM_ADMIN"||!offer||historical||offer.price_conflict)return;
  const price=Number(fields.get("price")),evidence=String(fields.get("evidence")??"").trim();
  if(!Number.isFinite(price)||price<=0||price>9999999999.99||Math.abs(price-Math.round(price*100)/100)>1e-8||!evidence){
   setMessage("Enter the verified customer-facing price and its memo evidence.");return;
  }
  await task(async()=>{
   const result=await invokePtgData("ptg-memos",{action:"registry-ad-approval",offerId:offer.offer_id,branchCode:branch.trim(),price,evidence,decision:"approve"},AbortSignal.timeout(20000));
   if(!result.ok)throw Error(typeof result.message==="string"?result.message:"Advertising approval failed.");
   invalidate();
   const rows=await candidates(offer.barcode,branch.trim());
   setOffers(rows);
   if(!validApproval(rows.find(row=>row.offer_id===offer.offer_id),philippineToday()))throw Error("The offer is still unavailable for export. Review the current memo and approval.");
   setMessage("Advertising price approved. Review the artwork before exporting.");
  });
 }
 async function upload(file:File|undefined){
  if(!file||!offer)return;
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>10*1024*1024){setMessage("Choose PNG, JPEG or WebP up to 10 MB.");return;}
  await task(async()=>{const src=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error("Photo could not be read."));reader.readAsDataURL(file);});const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");const nextPhoto=autoRemove?await cleanPhoto(src,tolerance,protectWhite):src;setOriginal(src);setPhoto(nextPhoto);setImageSource("");setSharedConfirmed(false);invalidate();});
 }
 async function searchLibrary(){
  if(!offer||!megaPostPhotoLibraryEnabled)return;
  await task(async()=>{resetLibrary();invalidate();const rows=await resolveMegaPostPhotos({barcode:offer.barcode,description:offer.description});setLibrary(rows);setMessage(rows.photos.length?"Review the library match before selecting the photo.":"No shared photo found. Upload a product image manually.");});
 }
 async function chooseLibraryPhoto(){
  if(!offer||!libraryConfirmed||!library?.photos.some(p=>p.id===librarySelection))return;
  await task(async()=>{invalidate();const src=await getMegaPostPhoto(librarySelection);const img=await image(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo exceeds 30 megapixels.");setOriginal(src);setPhoto(autoRemove?await cleanPhoto(src,tolerance,protectWhite):src);setMessage("Shared product photo selected. Confirm the artwork and source terms before export.");});
 }
 function applyTemplate(key:Template){
  if(key===template&&!design.customTemplateId&&!design.backgroundArtwork)return;
  setTemplate(key);
  setDesign(d=>({...d,customTemplateId:undefined,backgroundArtwork:undefined,layerOptions:d.backgroundArtwork?{...d.layerOptions,logo:{...d.layerOptions?.logo,hidden:false},headline:{...d.layerOptions?.headline,hidden:false},subtitle:{...d.layerOptions?.subtitle,hidden:false}}:d.layerOptions,background:templates[key].background,accent:templates[key].accent,
   headline:!!d.customTemplateId||!d.headline||d.headline===initialDesign.headline||d.headline===templates[template].label.toUpperCase()?templates[key].label.toUpperCase():d.headline,
   subtitle:!!d.customTemplateId||!d.subtitle||d.subtitle===initialDesign.subtitle||d.subtitle===templates[template].headline?templates[key].headline:d.subtitle}));
  invalidate();
 }
 function applyDeckDesign(nextTemplate:Template,nextLayout:Layout,nextSize:CanvasSize,nextDesign:Design){
  if(busy||lock.current)return false;
  // The template changes only artwork/layout. Product identity, source offer, photo,
  // original image, branch, freebie and memo terms remain independent on each slide.
  const deck=currentDeck().map(slide=>({...slide,thumbnail:undefined,project:{...slide.project,template:nextTemplate,layout:nextLayout,customSize:nextSize,design:structuredClone({...nextDesign,textEditing:{...nextDesign.textEditing,offer:slide.project.design.textEditing?.offer}})}}));
  setSlides(deck);setTemplate(nextTemplate);setLayout(nextLayout);setCustomSize(nextSize);setDesign(structuredClone({...nextDesign,textEditing:{...nextDesign.textEditing,offer:design.textEditing?.offer}}));
  setLivePreview("");invalidate();
  return true;
 }
 function applyCustomTemplate(record:CustomTemplate,unsaved=false){
  if(!applyDeckDesign(record.baseTemplate,record.layout,record.customSize??defaultCustomSize,{...record.design,customTemplateId:record.id}))return;
  const count=Math.max(1,slides.length);
  templateDialog.current?.close();
  setMessage(count>1?"Template applied to all "+count+" slides. Each slide retains its own product and photo.":unsaved?"Template opened. Adjust the layout, then reopen Templates and click Save template.":"Custom template applied to the current slide.");
 }
 function syncSlideLayout(){
  if(slides.length<2)return;
  if(applyDeckDesign(template,layout,customSize,design))setMessage("Current design applied to all "+slides.length+" slides. Product information preserved.");
 }
 function buildDraft():Draft{
  if(!canShowRequiredLayers(design))throw Error("Show the product photo, details, price, promotion period and footer before exporting.");
  const amount=selectedArtworkPrice(offer,philippineToday());
  if(hasUnverifiedText(design,offer))throw Error("Restore verified memo amounts and dates and include a product description before public export.");
  if(!offer||historical||amount===null||!confirmed||!photo||!branchName.trim()||!terms.trim())throw Error("An active selected memo, valid promotion price, photo, branch name, terms and confirmation are required.");
  if(offer.source_kind==="legacy"&&/^UNIT\s+ONLY/i.test(offer.offer_terms??"")&&!/UNIT\s+ONLY/i.test(terms))throw Error("Include UNIT ONLY in the public terms for this selected memo.");
  if(offer.source_kind==="legacy"&&/^FREE\s+(?:(?:FIRST|1ST)\s+)?10\s*(?:FT|FEET)\s+INSTALLATION/i.test(offer.offer_terms??"")&&!/FREE\s+(?:(?:FIRST|1ST)\s+)?10\s*(?:FT|FEET)\s+INSTALLATION/i.test(terms))throw Error("Include the selected free installation condition in the public terms.");
  const caption=[offer.source_kind==="srp"?"Available at our regular selling price.":captionLang==="Taglish"?"Sulit na deals, para sa iyo!":captionLang==="Filipino"?"Sulitin ang alok ngayong promo!":"Discover our latest promotional offer!",offer.campaign||templates[template].headline,offerFields(design,offer.offer_id,offer.barcode)?.details??(offer.product_description||offer.description),money.format(amount),freebie.trim(),period(offer),branchName.trim(),contact.trim(),terms.trim()].filter(Boolean).join("\n\n");
  return {id:crypto.randomUUID(),brandLogo,offer:{...offer},branch:branch.trim(),branchName:branchName.trim(),contact:contact.trim(),photo,template,layout,customSize,caption,terms:terms.trim(),freebie:freebie.trim(),design:structuredClone(design)};
 }
 async function verify(d:Draft){if(hasUnverifiedText(d.design,d.offer))throw Error("Manual price or date differs from the verified memo, or the description is empty.");const rows=await candidates(d.offer.barcode,d.branch,d.offer.source_kind==="srp"?"regular":"active");if(!sameSelectedArtwork(d.offer,rows.find(o=>o.offer_id===d.offer.offer_id),philippineToday()))throw Error("Approval or price changed for "+d.offer.barcode+". Reopen the promotion and review it again.");}
 async function designPreview(){await task(async()=>{if(!offer)throw Error("Select a promotion first.");const d:Draft={id:crypto.randomUUID(),brandLogo,offer,branch,branchName,contact,photo,template,layout,customSize,caption:"",terms,freebie,design:structuredClone(design)};const c=await render(d,true);setPreview(c.toDataURL("image/png"));setPreviewCaption("");});}
 async function previewDraft(add:boolean){await task(async()=>{const d=buildDraft();if(add&&queue.length>=20)throw Error("Queue limit is 20 advertisements.");await verify(d);const c=await render(d);setPreview(c.toDataURL("image/png"));setPreviewCaption(d.caption);if(add)setQueue(q=>[...q,d]);});}
 async function exportItems(items:Draft[],zip:boolean){
  if(!items.length)return;
  await task(async()=>{
   if(format==="jpg"&&items.some(item=>item.design.backgroundMode==="transparent"))throw Error("Choose PNG or PDF to export artwork with a transparent background.");
   const files:{name:string;bytes:Uint8Array<ArrayBuffer>}[]=[];
   for(const [i,d] of items.entries()){await verify(d);const c=await render(d,false,exportScale);const b=await encode(c,format,jpegQuality/100,exportScale),name=(!zip&&exportName.trim()?safeFileName(exportName.trim()):String(i+1).padStart(2,"0")+"-"+safeFileName(d.offer.barcode))+"."+format;
    if(!zip){await verify(d);download(b,name);setMessage("Artwork exported. Source and approval were verified.");return;}
    files.push({name,bytes:new Uint8Array(await b.arrayBuffer())},{name:name+".txt",bytes:new TextEncoder().encode(d.caption)});
   }
   // Verify every approval again before releasing a batch, which can take longer than one render.
   for(const d of items)await verify(d);
   download(storeZip(files),"MegaPost-Advertisements.zip");setMessage("ZIP exported with approved advertisements and captions.");
  });
 }
 const gridItems=queue.filter(item=>gridIds.includes(item.id));
 const gridKey=gridItems.map(item=>item.id).join("|")+"@"+exportScale;
 async function renderProductGrid(exportFile:boolean){
  await task(async()=>{
   if(gridItems.length<2||gridItems.length>4)throw Error("Select two to four ads for the product grid.");
   if(new Set(gridItems.map(item=>item.offer.barcode)).size!==gridItems.length)throw Error("Choose different products for the grid.");
   if(gridItems.some(item=>item.branch!==gridItems[0].branch))throw Error("All grid ads must belong to the same branch.");
   const [width,height]=canvasSize(gridItems[0].layout,gridItems[0].customSize);
   if(gridItems.some(item=>{const [w,h]=canvasSize(item.layout,item.customSize);return w!==width||h!==height;}))throw Error("All grid ads must use the same canvas dimensions.");
   if(exportFile&&format==="jpg"&&gridItems.some(item=>item.design.backgroundMode==="transparent"))throw Error("Choose PNG or PDF for ads with transparent backgrounds.");
   const columns=gridItems.length===3?3:2,rows=Math.ceil(gridItems.length/columns);
   const tileWidth=width*exportScale,tileHeight=height*exportScale;
   if(columns*tileWidth>6480||rows*tileHeight>6480||columns*tileWidth*rows*tileHeight>20000000)throw Error("The grid is too large. Use original resolution or smaller canvases.");
   const canvas=document.createElement("canvas");
   canvas.width=columns*tileWidth;canvas.height=rows*tileHeight;
   const context=canvas.getContext("2d");
   if(!context)throw Error("Canvas is unavailable.");
   for(const [index,item] of gridItems.entries()){
    await verify(item);
    const tile=await render(item,false,exportScale);
    context.drawImage(tile,index%columns*tileWidth,Math.floor(index/columns)*tileHeight);
    tile.width=0;tile.height=0;
   }
   if(!exportFile){setGridPreview({key:gridKey,src:canvas.toDataURL("image/png")});return;}
   const file=await encode(canvas,format,jpegQuality/100,exportScale);
   for(const item of gridItems)await verify(item);
   download(file,safeFileName(exportName.trim()||"MegaPost-product-grid")+"."+format);
   setMessage("Product grid exported. Every offer was verified.");
  });
 }
 if(!enabled)return <main className="shell"><section className="panel"><h1>MegaPost Studio</h1><p>This development module is not enabled.</p><Link href="/studios/">Back to Creative Studios</Link></section></main>;
 if(checking)return <main className="shell"><p role="status">Checking Studio authorization…</p></main>;
 if(autoRecoverScope&&recoveredScope!==autoRecoverScope)return <main className="shell"><p role="status">Recovering your MegaPost project…</p></main>;
 if(!account)return <main className="shell"><section className="panel"><p role="alert">{message}</p><Link href="/login/">Return to PTG login</Link></section></main>;
 const applications=[{name:"Price Tag Generator",href:withBasePath("/"),icon:"r6/Approved.ptg.png"},{name:"Sales Tracker",href:"/branchline/",icon:"r6/Approved.sales.png"},{name:"MegaFrame Studio",href:withBasePath("/studios/?studio=megaframe"),icon:"r6/Approved.megaframe.png"},{name:"MegaFlyer Studio",href:withBasePath("/studios/?studio=flyer"),icon:"r6/Approved.megaflyer.png"},{name:"MegaPost Studio",href:withBasePath("/studios/megapost/"),icon:"r6/Approved.megapost.svg"}];
 const [canvasWidth,canvasHeight]=canvasSize(layout,customSize);
 const amount=selectedArtworkPrice(offer,philippineToday());
 const eligible=!!offer&&!historical&&amount!==null;
 const hiddenRequired=missingRequiredLayers(design);
 const requiredVisible=hiddenRequired.length===0;
 const exportBlockers=[...(hasUnverifiedText(design,offer)?["Restore verified memo amounts and dates and include a product description."]:[]),...(!eligible?[pendingSlide?"Checking promotion information…":"Select a valid, authorized current promotion or regular price."]:[]),...(!photo?["Add the product photo."]:[]),...(!requiredVisible?["Hidden or transparent required layers: "+hiddenRequired.map(key=>requiredLayers[key]).join(", ")+"."]:[]),...(!branchName.trim()?["Enter the branch name."]:[]),...(!terms.trim()?["Enter the public promotion terms."]:[]),...(!confirmed?["Review the selected memo and tick the confirmation below."]:[])];
 function restoreRequiredLayers(){setDesign(d=>({...d,layerOptions:{...d.layerOptions,...Object.fromEntries(missingRequiredLayers(d).map(key=>[key,{...d.layerOptions?.[key],hidden:false,opacity:d.layerOptions?.[key]?.opacity===0?1:d.layerOptions?.[key]?.opacity}]))}}));invalidate();setMessage("Required layers restored. Review their placement and confirm the memo before export.");}
 const srp=offer?.display_srp??offer?.memo_srp;
 const savings=eligible&&srp&&amount!==null&&srp>amount?srp-amount:0;
 return <main className={"mp-shell"+(focus?" mp-focus":"")}>
  <header className="mp-header">
   <a onClick={saveBeforeNavigation} className="mp-brand-home" href="/branchline/apps/" aria-label="Branchline Workspace Home"><img src={withBasePath("/icons/r6/Approved.branchline.png")} alt=""/></a>
   <a onClick={saveBeforeNavigation} className="mp-wordmark" href="/branchline/apps/"><img src={withBasePath("/icons/r6/BranchlineWordartFull.png")} alt="Branchline Workspace"/></a>
   <img className="mp-megasaver" src={withBasePath("/icons/r6/FirstMegasaverHeader.png")} alt="1st Megasaver"/>
   <nav className="mp-header-apps" aria-label="Branchline applications">
    {applications.map(app=><a onClick={saveBeforeNavigation} key={app.name} href={app.href} title={app.name} aria-label={"Open "+app.name} aria-current={app.name==="MegaPost Studio"?"page":undefined}><img src={withBasePath("/icons/"+app.icon)} alt=""/></a>)}
   </nav>
   <details className="mp-account"><summary><strong>{account.displayName||account.username}</strong><small>{account.legacyRole||account.role}</small></summary><LogoutButton beforeLogout={persistBeforeLeaving}/></details>
  </header>
  <nav className={"mp-sidebar "+(sidebar?"expanded":"")} aria-label="MegaPost tools">
   <button type="button" onClick={()=>setSidebar(!sidebar)} aria-label="Toggle sidebar" aria-expanded={sidebar}><span>☰</span>{sidebar&&"Studio tools"}</button>
   {studioMenus.map(([name,icon])=><button type="button" key={name} title={name} aria-label={name} aria-pressed={panel===name} className={panel===name?"active":""} onClick={()=>openPanel(name)} aria-haspopup={name==="Templates"?"dialog":undefined}><span aria-hidden="true">{icon}</span>{sidebar&&name}</button>)}
  </nav>
  <div className="mp-work">
   <div className="mp-project-bar">
    <div className="mp-studio-title"><img src={withBasePath("/icons/r6/Approved.megapost.svg")} alt=""/><h1>MegaPost Studio</h1></div>
    <input aria-label="Project name" placeholder="Untitled project" value={projectTitle} maxLength={100} onChange={e=>setProjectTitle(e.target.value)}/>
    <span className="mp-save-status">{savedHint||"Unsaved changes"}</span>
    <button type="button" disabled={busy} onClick={()=>void newProject()}>New Project</button>
    <button disabled={busy||!offer||!projectTitle.trim()} onClick={()=>void saveCloud()}>Save</button>
    <button disabled={busy||!offer||!projectTitle.trim()} onClick={()=>void saveCloud(true)}>Save As</button>
    <button disabled={busy||!offer} onClick={()=>{if(eligible&&confirmed&&photo)void previewDraft(false);else void designPreview();openPanel("Export Artwork");}}>Preview</button>
    <button className="mp-primary" onClick={()=>openPanel("Export Artwork")}>Export Artwork</button>
    <button onClick={()=>setFocus(!focus)} aria-pressed={focus}>Focus mode</button>
   </div>
   {message&&<p className="mp-message" role="status">{message}</p>}
   <div className={"mp-workspace"+(contextOpen?"":" mp-context-closed")}>
    <aside className="mp-context" aria-label="Editing panel" hidden={!contextOpen}>
     <div className="mp-context-heading"><h2>{panel}</h2><button type="button" aria-label="Collapse editing panel" onClick={()=>setContextOpen(false)}>‹</button></div>
  <section className="mp-controls" id="mp-product" hidden={panel!=="Product Lookup"}>
   {account.role==="SYSTEM_ADMIN"&&!account.branchCode&&branchOptions.length>0?<label>Branch <select aria-label="Branch" value={branch} disabled={busy} onChange={e=>{setSlides([]);setActiveSlide(0);setRemovedSlide(undefined);pendingSlideRef.current=undefined;setPendingSlide(undefined);setBranch(e.target.value);const footer=branchFooter(e.target.value,branchOptions.find(option=>option.branch_code===e.target.value)?.branch_name??"");setBranchName(footer.name);setContact(footer.contact);setHistorical(undefined);setCloudProjects([]);setCloudCurrent(undefined);setCloudSelection("");setProjectTitle("");setOffers([]);setSelected("");setPhoto("");setOriginal("");resetLibrary();invalidate();}}><option value="">Choose a branch</option>{branchOptions.map(option=><option key={option.branch_code} value={option.branch_code}>{option.branch_name} ({option.branch_code})</option>)}</select></label>:<label>Branch code <input value={branch} disabled={busy||!!account.branchCode} onChange={e=>{setSlides([]);setActiveSlide(0);setRemovedSlide(undefined);pendingSlideRef.current=undefined;setPendingSlide(undefined);setBranch(e.target.value);const footer=branchFooter(e.target.value);setBranchName(footer.name);setContact(footer.contact);setHistorical(undefined);setCloudProjects([]);setCloudCurrent(undefined);setCloudSelection("");setProjectTitle("");setOffers([]);setSelected("");setPhoto("");setOriginal("");resetLibrary();invalidate();}}/></label>}
   {account.role==="SYSTEM_ADMIN"&&!account.branchCode&&branchListError&&<small>Branch list unavailable. Enter the exact PTG branch code, for example STG for Santiago.</small>}
   <div className="mp-row"><button type="button" aria-pressed={lookupMode==="barcode"} onClick={()=>setLookupMode("barcode")}>Barcode</button><button type="button" aria-pressed={lookupMode==="catalog"} onClick={()=>setLookupMode("catalog")}>Brand or model</button><button type="button" aria-pressed={lookupMode==="advanced"} onClick={()=>{setLookupMode("advanced");setCatalogProducts([]);}}>Advanced</button></div>
   <label>Promotion availability <select aria-label="Promotion availability" value={promotionScope} disabled={busy} onChange={e=>{setPromotionScope(e.target.value as PromotionScope);setOffers([]);setSelected("");setHistorical(undefined);resetLibrary();invalidate();}}><option value="active">Active promotions</option><option value="upcoming">Upcoming promotions (draft)</option><option value="expired">Previous promotions (draft)</option><option value="regular">Regular SRP (non-promotional artwork)</option></select></label>
   {lookupMode==="barcode"?<>
   <label>Exact product barcode <input value={barcode} disabled={busy} onChange={e=>{setBarcode(e.target.value);setHistorical(undefined);setOffers([]);setSelected("");setPhoto("");setOriginal("");resetLibrary();invalidate();}}/></label>
   <button className="admin-button" disabled={busy||!barcode.trim()||!branch.trim()} onClick={()=>void lookup()}>{promotionScope==="active"?"Find active offers":promotionScope==="upcoming"?"Find upcoming offers":promotionScope==="regular"?"Find regular SRP":"Find previous offers"}</button></>:<>
    {lookupMode==="advanced"&&<label>Catalog field <select value={catalogField} disabled={busy} onChange={e=>{setCatalogField(e.target.value as typeof catalogField);setCatalogProducts([]);}}><option value="category">Category</option><option value="sub_category">Subcategory</option><option value="brand">Brand</option><option value="description">Model or description</option></select></label>}
    <label>{lookupMode==="advanced"?"Search term":"Brand, model or description"} <input value={catalogQuery} maxLength={200} disabled={busy} onChange={e=>{setCatalogQuery(e.target.value);setCatalogProducts([]);}}/></label>
    <button type="button" disabled={busy||catalogQuery.trim().length<2} onClick={()=>void searchCatalog()}>Search product catalog</button>
    {catalogProducts.map(product=><button type="button" disabled={busy||!branch.trim()} key={product.barcode} onClick={()=>void lookup(product.barcode)}>{[product.brand,product.description,product.barcode].filter(Boolean).join(" · ")}</button>)}
   </>}
   {lookupMode==="advanced"&&offers.length>1&&<label>Filter matching memos <input value={memoFilter} onChange={e=>setMemoFilter(e.target.value)}/></label>}
   {offers.filter(o=>lookupMode!=="advanced"||[o.source_file,o.campaign].some(value=>value?.toLowerCase().includes(memoFilter.trim().toLowerCase()))).map(o=><label key={o.offer_id}><input type="radio" name="offer" checked={selected===o.offer_id} disabled={busy} onChange={()=>{setSelected(o.offer_id);setPhotoModel(o.description);resetLibrary();invalidate();setHistorical(undefined);setPhoto("");setOriginal("");setTerms(o.offer_terms&&/^(UNIT\s+ONLY|FREE\s+(?:(?:FIRST|1ST)\s+)?10\s*(?:FT|FEET)\s+INSTALLATION)/i.test(o.offer_terms)?o.offer_terms.split("/")[0].trim()+". Subject to availability and applicable terms.":"Subject to product availability and applicable promotion terms.");setDesign(d=>d.customTemplateId?d:({...d,headline:o.source_kind==="srp"?"REGULAR PRICE":o.campaign&&/payday/i.test(o.campaign)?"PAYDAY\nSULIT BUYS":o.campaign||"SPECIAL PROMOTION",subtitle:o.campaign&&/payday/i.test(o.campaign)?"Gawin nating sulit ang Payday mo!":""}));}}/><strong>{o.description}</strong> · {o.campaign||"Promotion"} · {period(o)}<small> · {o.source_file}{o.source_page>0?", page "+o.source_page:" (imported row)"} · {o.offer_terms?o.offer_terms+" · ":""} {typeof o.display_srp==="number"&&o.display_srp>0?"SRP "+money.format(o.display_srp)+" · ":""}{typeof o.tag_price==="number"&&o.tag_price>0?"PTG tag "+money.format(o.tag_price)+" · ":""}{selectedArtworkPrice(o,philippineToday())!==null?"Selectable promo price "+money.format(selectedArtworkPrice(o,philippineToday())!)+(o.price_conflict?" · Multiple active offers; confirm applicable memo":""):"Advertising authorization required"}</small></label>)}
   {offer&&<div className="mp-product-record">
    {brandLogo&&<img className="mp-brand-art" src={brandLogo} alt={(offer.brand||logoKey)+" PTG brand logo"}/>}
    <strong>{offer.brand||offer.description}</strong>
    <p>{offer.product_description||offer.description}</p>
    <p>{historical?.offer_id==="catalog-only"?"Catalog draft":historical?"Historical draft":offer.source_kind==="srp"?"Regular SRP":offer.valid_from>philippineToday()?"Upcoming promotion — draft only":offer.valid_to<philippineToday()?"Expired promotion — draft only":eligible?(offer.price_conflict?"Active promotion — multiple applicable offers":"Active promotion"):"Requires verification"}</p>
    <dl><dt>Memo</dt><dd>{offer.source_file}{offer.source_page>0?" · page "+offer.source_page:" · imported row"}</dd>{offer.offer_terms&&<><dt>Memo offer terms</dt><dd>{offer.offer_terms}</dd></>}<dt>Promo period</dt><dd>{period(offer)}</dd>{typeof srp==="number"&&srp>0&&<><dt>SRP</dt><dd>{money.format(srp)}</dd></>}{typeof offer.tag_price==="number"&&offer.tag_price>0&&<><dt>PTG tagged price</dt><dd>{money.format(offer.tag_price)}</dd></>}{savings>0&&srp&&<><dt>Savings</dt><dd>{money.format(savings)} · {Math.round(100*savings/srp)}%</dd></>}</dl>
    <p>{eligible?<>{offer.source_kind==="srp"?"Regular SRP: ":offer.tag_price===amount?"Selected promotion price: ":"Authorized advertising amount: "}<strong>{money.format(amount!)}</strong></>:historical?.offer_id==="catalog-only"?"No active promotion price for this branch.": offer.price_conflict?"Draft only. Resolve conflicting source prices before advertising approval.":offer.valid_from>philippineToday()?"Draft only. The promotion has not started.":offer.valid_to<philippineToday()?"Draft only. The promotion has ended.":"Draft only. Advertising authorization is required."}</p>
    {eligible&&offer.price_conflict&&<p>Multiple active offers: verify the exact selected memo, price column, effective dates, bundle contents and payment method. Do not combine prices or terms across memos.</p>}
    {account.role==="SYSTEM_ADMIN"&&!eligible&&!historical&&!offer.price_conflict&&!offer.source_kind&&offer.valid_from<=philippineToday()&&philippineToday()<=offer.valid_to&&<details key={offer.offer_id}>
     <summary>Approve advertising price</summary>
     <form className="mp-controls" onSubmit={event=>{event.preventDefault();void authorizeAdvertising(new FormData(event.currentTarget));}}>
      <label>Verified customer-facing price (PHP) <input name="price" type="number" min="0.01" max="9999999999.99" step="0.01" required disabled={busy}/></label>
      <label>Authorization evidence <textarea name="evidence" required maxLength={1000} placeholder="Memo reference, page and applicable price column" disabled={busy}/></label>
      <button type="submit" className="admin-button" disabled={busy}>Approve and use this price</button>
     </form>
    </details>}
    <button type="button" onClick={()=>openPanel("Product Photos")}>Find product photo</button>
   </div>}
  </section>
  {offer&&<section className="mp-controls" id="mp-photo-tools" hidden={panel!=="Product Photos"}>
   <fieldset disabled={busy}>
    {megaPostPhotoLibraryEnabled&&<details><summary>Shared MegaFlyer product photo library</summary>
      <button type="button" disabled={busy} onClick={()=>void searchLibrary()}>Find matching product photos</button>
      {library&&<><p>{library.match==="barcode"?"Barcode match":library.match==="model"?"Model suggestion":library.match==="description"?"Description suggestion — verify manually":"No match"}.</p>
      {library.photos.map(p=><label key={p.id}><input type="radio" name="shared-photo" checked={librarySelection===p.id} onChange={()=>{setLibrarySelection(p.id);setLibraryConfirmed(false);}}/>{[p.barcode_norm,p.brand_norm,p.model_norm,p.description,p.is_primary?"Primary":""].filter(Boolean).join(" · ")}</label>)}
      {!!library.photos.length&&<><label><input type="checkbox" checked={libraryConfirmed} onChange={e=>setLibraryConfirmed(e.target.checked)}/> I verified that this is the exact product being advertised.</label>
      <button type="button" disabled={busy||!libraryConfirmed||!librarySelection} onClick={()=>void chooseLibraryPhoto()}>Use selected shared photo</button></>}</>}
    </details>}
    <details><summary>Company-wide MegaPost photo library</summary><button type="button" onClick={()=>void listShared()}>Find saved barcode photos</button>{sharedPhotos.map(p=><label key={p.id}><input type="radio" name="shared-mp" checked={sharedSelection===p.id} onChange={()=>{setSharedSelection(p.id);setSharedConfirmed(false);}}/>{p.description} · {p.created_at?.slice(0,10)}</label>)}<label><input type="checkbox" checked={sharedConfirmed} onChange={e=>setSharedConfirmed(e.target.checked)}/> I verified the selected or imported photo shows the exact product.</label><div className="mp-row"><button type="button" disabled={!sharedSelection||!sharedConfirmed} onClick={()=>void useShared()}>Use shared photo</button><button type="button" disabled={!photo||!original||!sharedConfirmed} onClick={()=>void sharePhoto()}>Save photo to company library</button></div></details>
    <label>Exact model number (optional search fallback) <input value={photoModel} maxLength={100} onChange={e=>setPhotoModel(e.target.value)}/></label><button type="button" onClick={()=>void officialSearch()}>Search official product photos</button>
    <div className="mp-site-results">{sitePhotos.map(p=><label key={p.original}><input type="radio" name="site-photo" checked={siteSelected===p.original} onChange={()=>{setSiteSelected(p.original);setSiteConfirmed(false);}}/><img src={p.preview} alt={p.title} loading="lazy" referrerPolicy="no-referrer"/><span>{p.title} · {p.match==="barcode"?"Exact barcode":"Model suggestion"}</span></label>)}</div>{!!sitePhotos.length&&<><label><input type="checkbox" checked={siteConfirmed} onChange={e=>setSiteConfirmed(e.target.checked)}/> I verified the exact product model.</label><button disabled={!siteConfirmed||!siteSelected} type="button" onClick={()=>void importURL(siteSelected)}>Use selected official photo</button></>}
    <small>Search runs inside MegaPost using the same official catalog as MegaFlyer. No external website navigation is required.</small>
    <label>Official image URL <input type="url" value={photoURL} onChange={e=>setPhotoURL(e.target.value)} placeholder="https://www.1stmegasaver.com.ph/..."/></label><button type="button" disabled={!photoURL.trim()} onClick={()=>void importURL()}>Import official image URL</button><small>If the official catalog or image service is unavailable, upload the exact product photo manually.</small>
    <label>Photo background integration <select value={design.photoBackdrop??"blend"} onChange={e=>{setDesign(d=>({...d,photoBackdrop:e.target.value as Design["photoBackdrop"]}));invalidate();}}><option value="cutout">Transparent cutout</option><option value="blend">Blend with template</option><option value="matched">Template-matched fill</option><option value="spotlight">Soft spotlight / stage</option></select></label>
    <label><input type="checkbox" checked={autoRemove} onChange={e=>setAutoRemove(e.target.checked)}/> Remove white background on import (optional)</label>
    <small>Safe cutout is enabled by default; existing transparent catalog photos are preserved and the original is always retained. Compare the result or restore the original if any product detail is affected.</small>
    <label><input type="checkbox" checked={protectWhite} onChange={e=>setProtectWhite(e.target.checked)}/> Protect white appliance casing (recommended)</label>
    <small>For white-on-white photos, protection favors preserving the product. Turn it off only if you need stronger background removal.</small>
    <label>Background sensitivity <input type="range" min={0} max={70} value={tolerance} onChange={e=>setTolerance(+e.target.value)}/></label><div className="mp-row"><button type="button" disabled={!original} onClick={()=>void task(async()=>{setPhoto(await cleanPhoto(original,tolerance,protectWhite));setGapUndo([]);invalidate();})}>Remove white background</button><button type="button" disabled={!original} onClick={()=>{setPhoto(original);setGapUndo([]);setGapMode(false);invalidate();}}>Restore original</button></div>
    {photo&&<>
     <label>Photo sharpness <select value={design.photoSharpness??42} onChange={e=>{setDesign(d=>({...d,photoSharpness:+e.target.value}));invalidate();}}><option value={0}>Off</option><option value={42}>Standard</option><option value={75}>Stronger</option></select></label><small>Non-destructive preview and export enhancement. Use a higher-resolution source if details are missing.</small>
     {photoInfo&&<p role="status" className="mp-cutout-status">{photoInfo.width} × {photoInfo.height} px · {Math.min(photoInfo.width,photoInfo.height)<400?"Low-resolution source: use a larger original for more detail. ":""} {photoInfo.status==="review"?"Cutout needs review — background may remain or product may touch the edges. Compare with the original or use Precise product outline.":"Transparent margins detected. Inspect the product edges before export."}</p>}
     <div className="mp-row"><button type="button" disabled={!original||busy} aria-pressed={outlineMode} onClick={()=>{setOutlineMode(v=>!v);setOutlinePoints([]);setGapMode(false);}}>{outlineMode?"Cancel outline":"Precise product outline"}</button></div>
     {outlineMode&&original&&<div className="mp-controls">
      <small>Mark points along the product’s true outer edge on the original photo. Follow curves with extra points. Apply to keep everything inside; nothing is reconstructed or recolored.</small>
      <button type="button" aria-label="Mark product outline" style={{position:"relative",display:"block",padding:0,border:0,width:"100%",cursor:"crosshair",lineHeight:0}} onClick={e=>{if(busy||outlinePoints.length>=100)return;const b=e.currentTarget.getBoundingClientRect();setOutlinePoints(p=>[...p,{x:Math.max(0,Math.min(1,(e.clientX-b.left)/b.width)),y:Math.max(0,Math.min(1,(e.clientY-b.top)/b.height))}]);}}>
       <img src={original} alt="Original photo for precise outline" style={{display:"block",width:"100%",height:"auto"}}/>
       <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" style={{position:"absolute",inset:0,width:"100%",height:"100%",pointerEvents:"none"}}><polygon points={outlinePoints.map(p=>p.x*1000+","+p.y*1000).join(" ")} fill="#00b8ff22" stroke="#00b8ff" strokeWidth="2" vectorEffect="non-scaling-stroke"/>{outlinePoints.map((p,i)=><circle key={i} cx={p.x*1000} cy={p.y*1000} r="6" fill="#fff" stroke="#0066bb" strokeWidth="2"/>)}</svg>
      </button>
      <div className="mp-row"><button type="button" disabled={!outlinePoints.length} onClick={()=>setOutlinePoints(p=>p.slice(0,-1))}>Undo outline point</button><button type="button" disabled={!outlinePoints.length} onClick={()=>setOutlinePoints([])}>Clear outline</button><button type="button" disabled={busy||outlinePoints.length<3} onClick={()=>void task(async()=>{const next=await outlinePhoto(original,outlinePoints);setGapUndo(v=>[...v.slice(-4),photo]);setPhoto(next);setOutlineMode(false);setOutlinePoints([]);invalidate();setMessage("Product outline applied from the original photo.");})}>Apply product outline</button></div>
     </div>}
     <div className="mp-row"><button type="button" aria-pressed={gapMode} disabled={busy} onClick={()=>{setGapMode(v=>!v);setOutlineMode(false);}}>{gapMode?"Finish gap cleanup":"Remove enclosed background"}</button><button type="button" disabled={busy||!gapUndo.length} onClick={()=>{setPhoto(gapUndo[gapUndo.length-1]);setGapUndo(v=>v.slice(0,-1));invalidate();}}>Undo gap cleanup</button></div>
     {gapMode&&<small>Click the unwanted light area inside the handle or other gap. Start with low sensitivity. The connected matching region becomes transparent; undo if product details are affected.</small>}
     <img className="mp-photo" src={photo} alt="Selected product photo" style={gapMode?{cursor:"crosshair",display:"block",width:"auto",height:"auto",maxHeight:"none",maxWidth:"100%"}:undefined} onClick={e=>{if(!gapMode||busy)return;const rect=e.currentTarget.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width,y=(e.clientY-rect.top)/rect.height;void task(async()=>{const next=await cleanGap(photo,x,y,tolerance);setGapUndo(v=>[...v.slice(-4),photo]);setPhoto(next);invalidate();setMessage("Selected background gap removed. Inspect the cutout or undo if necessary.");});}}/>
    </>}
    {original&&photo!==original&&<details><summary>Compare with original photo</summary><img className="mp-photo" src={original} alt="Original product photo"/></details>}
    <div className="mp-photo-drop" tabIndex={0} aria-label="Drop or paste a product photo"
     onDragOver={event=>{if(event.dataTransfer.types.includes("Files"))event.preventDefault();}}
     onDrop={event=>{event.preventDefault();if(!busy)void upload(event.dataTransfer.files[0]);}}
     onPaste={event=>{const file=Array.from(event.clipboardData.files).find(item=>item.type.startsWith("image/"));if(file&&!busy){event.preventDefault();void upload(file);}}}>
     Drop a photo here, or focus this area and paste an image.
    </div>
    <label>Product photo (manual upload) <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file);}}/></label>
   </fieldset></section>}
   {panel==="Product Photos"&&!offer&&<p className="mp-empty">Select a product to search for or import a photo.</p>}
   <section className="mp-controls" id="mp-layout" hidden={panel!=="Canvas & Layout"}><p>Use Smart Arrange in the canvas toolbar to separate product and details based on the photo and canvas proportions. Your existing manual layout is retained until you choose it; Undo restores the previous arrangement.</p></section>
   <section className="mp-controls" id="mp-text" hidden={panel!=="Text & WordArt"}><div id="mp-text-controls"/></section>
   <section className="mp-controls" id="mp-background" hidden={panel!=="Background & Decorations"}><div id="mp-background-controls"/></section>
   <section className="mp-controls" id="mp-settings" hidden={panel!=="Settings"}><label>Caption language <select value={captionLang} onChange={e=>{setCaptionLang(e.target.value);invalidate();}}>{["Taglish","English","Filipino"].map(v=><option key={v}>{v}</option>)}</select></label></section>
   <section className="mp-controls" id="mp-branch" hidden={panel!=="Branch Information"}>
    <label>Branch name <input maxLength={80} value={branchName} disabled={!!account.branchName} onChange={e=>{setBranchName(e.target.value);invalidate();}}/></label>
    <label>Public contact details <input maxLength={100} value={contact} onChange={e=>{setContact(e.target.value);invalidate();}}/></label>
    <label>Authorized freebie description (optional) <input maxLength={100} value={freebie} onChange={e=>{setFreebie(e.target.value);invalidate();}}/></label>
    <label>Public promotional restrictions / terms <textarea maxLength={200} value={terms} onChange={e=>{setTerms(e.target.value);invalidate();}}/></label>
   </section>
  <section className="mp-controls" id="mp-preflight" hidden={panel!=="Export Artwork"}>
    {panel==="Export Artwork"&&<MultiFormatPreview draft={{id:"format-preview",brandLogo,offer:offer??templateProduct,branch,branchName,contact,photo,template,layout,customSize,caption:"",terms,freebie,design}} disabled={busy}/>}
    {!requiredVisible&&<p>Show the product photo, details, price, promotion period and footer before exporting.</p>}
    <button type="button" onClick={()=>void designPreview()} disabled={!offer||busy}>Refresh draft preview</button>

    <button className="admin-button" type="button" disabled={hasUnverifiedText(design,offer)||!requiredVisible||!eligible||!confirmed||!photo||!branchName.trim()||!terms.trim()} onClick={()=>void previewDraft(false)}>Generate preview</button>
    <button className="admin-button" type="button" disabled={hasUnverifiedText(design,offer)||!requiredVisible||!eligible||!confirmed||!photo||!branchName.trim()||!terms.trim()||queue.length>=20} onClick={()=>void previewDraft(true)}>Add to batch</button>
   </section>
  {preview&&<section className="mp-controls" hidden={panel!=="Export Artwork"}><h3>Artwork preview</h3><img src={preview} alt="Approved promotion artwork preview" style={{width:"100%",maxWidth:500,height:"auto"}}/><textarea readOnly rows={9} value={previewCaption}/><button disabled={busy} onClick={()=>void navigator.clipboard.writeText(previewCaption).then(()=>setMessage("Caption copied.")).catch(()=>setMessage("Select caption text to copy."))}>Copy caption</button></section>}
  <section className="mp-controls" id="mp-projects" hidden={panel!=="Projects"}><div className="mp-row"><button disabled={busy||!offer||!projectTitle.trim()} onClick={()=>void saveCloud()}>Save to branch cloud</button><button disabled={busy||!offer||!projectTitle.trim()} onClick={()=>void saveCloud(true)}>Duplicate as new project</button><button disabled={busy||!draftScope} onClick={()=>void refreshProjects()}>List branch projects</button></div><label>Saved cloud project <select value={cloudSelection} onChange={e=>setCloudSelection(e.target.value)}><option value="">Choose project</option>{cloudProjects.map(p=><option key={p.id} value={p.id}>{p.title} · r{p.revision}{p.can_edit?"":" (read-only)"}</option>)}</select></label><button disabled={busy||!cloudSelection} onClick={()=>void openCloud()}>Retrieve cloud project</button><button disabled={busy||!cloudCurrent?.can_edit} onClick={()=>void deleteCloud()}>Delete saved cloud project</button><p>Local drafts and backups include all slides for this account and branch. Cloud Save stores the current slide only. Price approval is always checked again.</p><p role="status">{savedHint}</p>{blockedRecoveryScope===draftScope&&draftScope&&<p role="alert">Original local draft preserved. Retry Retrieve saved project; export current edits as a separate backup before replacing them.</p>}<div className="mp-row"><button disabled={busy||(!offer&&!slides.length)||!draftScope||blockedRecoveryScope===draftScope} onClick={()=>void task(async()=>{if(recoveryBlocked.current.has(draftScope))throw Error("Local recovery is unresolved; original draft preserved.");await writeLocalProject(draftScope,localSnapshot());setSavedHint("Saved on this device.");})}>Save project</button><button disabled={busy||!draftScope} onClick={()=>void retrieveProject(undefined,true)}>Retrieve saved project</button><button disabled={busy||(!offer&&!slides.length)} onClick={()=>download(new Blob([JSON.stringify(localSnapshot())],{type:"application/json"}),"MegaPost-"+safeFileName(barcode)+".json")}>Download project backup</button></div><label>Import project backup <input disabled={busy||!draftScope} type="file" accept=".json,application/json" onChange={e=>void loadBackup(e.target.files?.[0])}/></label></section>
  <section className="mp-controls" id="mp-export" hidden={panel!=="Export Artwork"}><h3>Export queue ({queue.length}/20)</h3><p>Every export checks the live selected memo, price and dates. Changed or expired promotions are blocked.</p>
   <label>File format <select disabled={busy} value={format} onChange={e=>setFormat(e.target.value as ExportFormat)}><option value="png">PNG</option><option value="jpg">JPEG</option><option value="pdf">PDF</option></select></label>
   {format==="jpg"&&(design.backgroundMode==="transparent"||queue.some(item=>item.design.backgroundMode==="transparent"))&&<p>Choose PNG or PDF to export artwork with a transparent background.</p>}
   <label>File name (optional) <input value={exportName} maxLength={80} disabled={busy} onChange={e=>setExportName(e.target.value)} placeholder="Use product barcode"/></label>
   <div className="mp-export-readiness" aria-label="Export readiness"><strong>{exportBlockers.length?"Before exporting":"Ready to export"}</strong>{exportBlockers.length>0&&<ul>{exportBlockers.map(reason=><li key={reason}>{reason}</li>)}</ul>}{!requiredVisible&&<button type="button" disabled={busy} onClick={restoreRequiredLayers}>Show required layers</button>}{eligible&&offer&&<p>Source: {offer.source_file}{offer.source_page>0?", page "+offer.source_page:" (imported row)"} · {period(offer)} · {money.format(amount!)}. Verify the price, dates, payment and public terms. Imported artwork must agree with the source.</p>}<label><input type="checkbox" checked={confirmed} disabled={busy||!eligible||!photo||!requiredVisible} onChange={e=>{setConfirmed(e.target.checked);setPreview("");setPreviewCaption("");}}/> I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.</label></div>
   <button type="button" disabled={busy||(format==="jpg"&&design.backgroundMode==="transparent")||hasUnverifiedText(design,offer)||!requiredVisible||!eligible||!confirmed||!photo||!branchName.trim()||!terms.trim()} onClick={()=>{try{void exportItems([buildDraft()],false);}catch(error){setMessage(error instanceof Error?error.message:"Artwork is unavailable.");}}}>Export current artwork</button>
   <label>Export resolution <select disabled={busy} value={exportScale} onChange={e=>setExportScale(Number(e.target.value))}><option value={1}>Original (1×)</option><option value={2}>High resolution (2×)</option></select></label>
   {format==="jpg"&&<label>JPEG quality ({jpegQuality}%) <input type="range" min={50} max={100} value={jpegQuality} disabled={busy} onChange={e=>setJpegQuality(Number(e.target.value))}/></label>}
   {format==="pdf"&&<p>Resolution controls image detail. PDF page size stays the same.</p>}
   {queue.map(d=><div key={d.id}>{queue.length>=2&&<label><input type="checkbox" aria-label={"Include "+d.offer.barcode+" in product grid"} checked={gridIds.includes(d.id)} disabled={busy||gridIds.length>=4&&!gridIds.includes(d.id)} onChange={e=>setGridIds(ids=>e.target.checked?[...ids,d.id]:ids.filter(id=>id!==d.id))}/> Include in product grid</label>}<strong>{d.offer.description}</strong> · {money.format(selectedArtworkPrice(d.offer,philippineToday())??0)} · {canvasSize(d.layout,d.customSize).map(size=>size*exportScale).join(" × ")} · {d.offer.source_file}{d.offer.source_page>0?", p. "+d.offer.source_page:" (imported row)"}<button disabled={busy||(format==="jpg"&&d.design.backgroundMode==="transparent")} onClick={()=>void exportItems([d],false)}>{format==="pdf"?"Export PDF":"Export image"}</button><button disabled={busy} onClick={()=>{setGridIds(ids=>ids.filter(id=>id!==d.id));setQueue(q=>q.filter(x=>x.id!==d.id));}}>Remove</button></div>)}
   {queue.length>=2&&<div className="mp-product-record">
    <h3>Multi-product grid</h3>
    <p>Choose two to four ads with different products, matching canvas dimensions, and the same branch.</p>
    <div className="mp-row"><button disabled={busy||gridItems.length<2} onClick={()=>void renderProductGrid(false)}>Preview product grid</button><button disabled={busy||gridItems.length<2} onClick={()=>void renderProductGrid(true)}>Download product grid</button></div>
    {gridPreview?.key===gridKey&&<img src={gridPreview.src} alt="Product grid preview" style={{width:"100%",height:"auto"}}/>}
   </div>}
   <button className="admin-button" disabled={busy||!queue.length||(format==="jpg"&&queue.some(item=>item.design.backgroundMode==="transparent"))} onClick={()=>void exportItems(queue,true)}>Export batch ZIP</button>
  </section>
    </aside>
    {!contextOpen&&!focus&&<button className="mp-open-context" onClick={()=>setContextOpen(true)}>Editing panel</button>}
    <Editor key={activeSlide} source={{...sourceText(offer,true),terms,freebie,branchName,contact}} changeFooter={(k,v)=>{if(k==="terms")setTerms(v);else if(k==="freebie")setFreebie(v);else if(k==="branchName")setBranchName(v);else setContact(v);invalidate();}} design={design} change={d=>{setDesign(d);invalidate();}} preview={preview||livePreview} ratio={canvasWidth/canvasHeight} photoRatio={photoInfo?.ratio??1} zoom={zoom} setZoom={setZoom} focus={focus} openPanel={openPanel}/>
   </div>
   {!focus&&<section className="mp-tray" aria-label="Promotion slides">
    <div className="mp-tray-bar"><strong>Slides ({Math.max(1,slides.length)}/20)</strong><button disabled={busy||!branch.trim()||slides.length>=20} onClick={()=>addSlide()}>+ Add slide</button><button disabled={busy||!branch.trim()||slides.length>=20} onClick={()=>addSlide(true)}>Duplicate slide</button>{removedSlide&&<button disabled={busy||slides.length>=20} onClick={undoRemoveSlide}>Undo delete</button>}<button disabled={busy||slides.length<2} onClick={syncSlideLayout}>Apply layout to all slides</button><button className="mp-tray-toggle" aria-expanded={trayOpen} onClick={()=>setTrayOpen(!trayOpen)}>{trayOpen?"Collapse tray":"Expand tray"}</button></div>
    {trayOpen&&<div className="mp-tray-body"><button aria-label="Previous slides" onClick={()=>trayScroll.current?.scrollBy({left:-280,behavior:"smooth"})}>‹</button><div className="mp-template-strip" ref={trayScroll}>{Array.from({length:Math.max(1,slides.length)},(_,index)=>{const s=slides[index],current=index===activeSlide,src=current?(livePreview||design.backgroundArtwork||templatePreviews[template]):(s?.thumbnail||s?.project.design.backgroundArtwork||templatePreviews[s?.project.template??template]);return <div className="mp-slide-card" key={index}><button type="button" className="mp-slide-select" aria-label={"Slide "+(index+1)} aria-pressed={current} disabled={busy} onClick={()=>selectSlide(index)}>{src?<img className="mp-artwork-thumb" src={src} alt=""/>:null}<strong>Slide {index+1}</strong><small className="mp-slide-title">{current?(offer?.product_description||offer?.description||templates[template].label):s?.label||"Promotion"}</small></button>{slides.length>1&&<button type="button" className="mp-slide-delete" disabled={busy} aria-label={"Delete slide "+(index+1)} title={"Delete slide "+(index+1)} onClick={()=>removeSlide(index)}>×</button>}</div>;})}</div><button aria-label="Next slides" onClick={()=>trayScroll.current?.scrollBy({left:280,behavior:"smooth"})}>›</button></div>}
   </section>}
   <dialog className="mp-template-dialog" ref={templateDialog} aria-labelledby="mp-template-dialog-title" onClick={e=>{if(e.target===e.currentTarget){const b=e.currentTarget.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)e.currentTarget.close();}}}>
    <div className="mp-template-dialog-header"><h2 id="mp-template-dialog-title">Choose a template</h2><button type="button" aria-label="Close templates" onClick={()=>templateDialog.current?.close()}>✕</button></div>
    <p>Imported and saved custom templates apply to every slide in this project. Product records and photos stay independent.</p>
    <TemplateManager scope={JSON.stringify(["r6","personal-templates",account.username])} legacyScope={draftScope?"r6::"+draftScope:""} sharedBranch={branch.trim()} baseTemplate={template} design={design} layout={layout} customSize={customSize} canPublishCompany={account.role==="SYSTEM_ADMIN"} cloud={(operation,fields)=>resources("megapost-template",operation,fields)} onApply={applyCustomTemplate} onPreview={record=>render({id:"custom-template",offer:templateProduct,branch:"",branchName:"",contact:"",photo:"",template:record.baseTemplate,layout:record.layout,customSize:record.customSize,caption:"",terms:"",freebie:"",design:record.design},true,.15).then(canvas=>canvas.toDataURL("image/png"))}/>
    <label>Search templates <input value={templateSearch} onChange={e=>setTemplateSearch(e.target.value)}/></label>
    <div className="mp-template-strip mp-template-grid">{Object.entries(templates).filter(([,t])=>t.label.toLowerCase().includes(templateSearch.toLowerCase())).map(([key,t])=><button type="button" key={key} aria-pressed={template===key} onClick={()=>{applyTemplate(key as Template);templateDialog.current?.close();}}>{templatePreviews[key as Template]?<img className="mp-artwork-thumb" src={templatePreviews[key as Template]} alt=""/>:<span className="mp-template-thumb" style={{background:t.background,borderColor:t.accent}} aria-hidden="true"><b>{t.label}</b><i/><em/></span>}{t.label}</button>)}</div>
   </dialog>
   <div className="mp-status-bar"><label>Canvas size <select value={layout} onChange={e=>{setLayout(e.target.value as Layout);invalidate();}}>{Object.entries(layouts).map(([key,dim])=><option key={key} value={key}>{({square:"Square",portrait:"Portrait",story:"Facebook Story",instagramStory:"Instagram Story",landscape:"Landscape",highResolutionSquare:"High-resolution square"} as const)[key as PresetLayout]} · {dim.join(" × ")}</option>)}<option value="custom">Custom</option></select></label>{layout==="custom"&&<form className="mp-custom-size" onSubmit={event=>{event.preventDefault();const fields=new FormData(event.currentTarget);const size=[Number(fields.get("width")),Number(fields.get("height"))];if(!isCustomSize(size))return;setCustomSize(size);invalidate();}} key={customSize.join("x")}><label>Width (px) <input name="width" type="number" min={480} max={2160} required defaultValue={customSize[0]}/></label><label>Height (px) <input name="height" type="number" min={480} max={2160} required defaultValue={customSize[1]}/></label><button>Apply size</button></form>}<label>Zoom <input type="range" min={40} max={160} value={zoom} onChange={e=>setZoom(+e.target.value)}/></label><output>{zoom}%</output><button onClick={()=>setZoom(100)}>Fit to screen</button></div>
 </div></main>;
}
