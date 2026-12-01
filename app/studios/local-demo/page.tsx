"use client";
import {Suspense,useEffect,useMemo,useRef,useState} from "react";
import {useSearchParams} from "next/navigation";
import Link from "next/link";
import {useLocalLabDraft,isLocalDraftImage} from "@/lib/ptg/r6-local-draft";

type Photo={src:string;name:string};
type WorkshopDraft={photos:Photo[];title:string;background:string;accent:string;fill:boolean;columns:number};
function validWorkshop(v:unknown):v is WorkshopDraft {
 const d=v as WorkshopDraft;
 return !!d&&Array.isArray(d.photos)&&d.photos.length<=4&&d.photos.every(p=>!!p&&isLocalDraftImage(p.src)&&!!p.src&&typeof p.name==="string"&&p.name.length<=255)&&typeof d.title==="string"&&d.title.length<=60&&[d.background,d.accent].every(c=>typeof c==="string"&&/^#[0-9a-f]{6}$/i.test(c))&&typeof d.fill==="boolean"&&[1,2].includes(d.columns);
}
const load=(src:string)=>new Promise<HTMLImageElement>((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error("Could not load photo"));img.src=src;});
const read=(file:File)=>new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error("Could not read photo"));reader.readAsDataURL(file);});
function fit(ctx:CanvasRenderingContext2D,img:HTMLImageElement,x:number,y:number,w:number,h:number,fill:boolean){
 const scale=(fill?Math.max:Math.min)(w/img.naturalWidth,h/img.naturalHeight);const iw=img.naturalWidth*scale,ih=img.naturalHeight*scale;
 ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.drawImage(img,x+(w-iw)/2,y+(h-ih)/2,iw,ih);ctx.restore();
}
function LocalStudio(){
 const query=useSearchParams(),flyer=query.get("studio")==="flyer",name=flyer?"MegaFlyer":"MegaFrame";
 const [photos,setPhotos]=useState<Photo[]>([]),[title,setTitle]=useState(flyer?"SAMPLE SAVINGS":"SAMPLE MEMORIES"),[background,setBackground]=useState("#0b367a"),[accent,setAccent]=useState("#e8bd41"),[fill,setFill]=useState(true),[columns,setColumns]=useState(2),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const canvas=useRef<HTMLCanvasElement>(null);
 const snapshot=useMemo<WorkshopDraft>(()=>({photos,title,background,accent,fill,columns}),[photos,title,background,accent,fill,columns]);
 const localDraft=useLocalLabDraft(flyer?"megaflyer":"megaframe",snapshot,validWorkshop,d=>{setPhotos(d.photos);setTitle(d.title);setBackground(d.background);setAccent(d.accent);setFill(d.fill);setColumns(d.columns);});
 useEffect(()=>{
  let active=true;
  void Promise.all(photos.map(p=>load(p.src))).then(images=>{
   const c=canvas.current,ctx=c?.getContext("2d");if(!active||!c||!ctx)return;
   const w=c.width,h=c.height;ctx.fillStyle=background;ctx.fillRect(0,0,w,h);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
   ctx.fillStyle=accent;ctx.fillRect(24,24,w-48,h-48);ctx.fillStyle=background;ctx.fillRect(34,34,w-68,h-68);
   ctx.fillStyle="#fff";ctx.textAlign="center";ctx.font="bold 58px Arial";ctx.fillText(title,w/2,119,w-100);
   const count=Math.max(flyer?2:1,images.length),cols=Math.min(columns,count),rows=Math.ceil(count/cols),gap=22,cw=(w-100-gap*(cols-1))/cols,ch=(h-250-gap*(rows-1))/rows;
   for(let i=0;i<count;i++){
    const x=50+(i%cols)*(cw+gap),y=154+Math.floor(i/cols)*(ch+gap);
    ctx.fillStyle="#f2f4f8";ctx.fillRect(x,y,cw,ch);
    const photoHeight=flyer?ch*.7:ch;
    if(images[i])fit(ctx,images[i],x,y,cw,photoHeight,fill);
    else{ctx.fillStyle="#cbd5e1";ctx.fillRect(x+12,y+12,cw-24,photoHeight-24);ctx.fillStyle="#334155";ctx.font="bold 22px Arial";ctx.fillText("Import sample photo",x+cw/2,y+photoHeight/2,cw-32);}
    if(flyer){ctx.fillStyle="#142c54";ctx.font="bold 24px Arial";ctx.fillText("Sample product "+(i+1),x+cw/2,y+ch*.80,cw-20);ctx.font="bold 32px Arial";ctx.fillText("₱"+[1490,1990,9990,12990][i%4],x+cw/2,y+ch*.93,cw-20);}
   }
   ctx.fillStyle="#b91c1c";ctx.fillRect(34,h-86,w-68,52);ctx.fillStyle="#fff";ctx.font="bold 26px Arial";ctx.fillText("R6 SAMPLE · NOT FOR PUBLICATION",w/2,h-51,w-100);
  }).catch(()=>{if(active)setMessage("Preview failed. Remove the photo and retry.");});
  return()=>{active=false;};
 },[photos,title,background,accent,fill,columns,flyer]);
 async function add(files:FileList|null){
  if(!files?.length||busy)return;setBusy(true);setMessage("");
  try{
   if(files.length+photos.length>4)throw Error("Use up to four sample photos.");
   const next:Photo[]=[];
   for(const file of Array.from(files)){
    if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>12*1024*1024)throw Error("Use PNG, JPG or WebP files up to 12 MB each.");
    const src=await read(file);const img=await load(src);if(img.naturalWidth*img.naturalHeight>30000000)throw Error("Photo dimensions exceed the sample limit.");
    next.push({src,name:file.name});
   }
   setPhotos(p=>[...p,...next]);
  }catch(e){setMessage(e instanceof Error?e.message:"Import failed.");}finally{setBusy(false);}
 }
 function exportPhoto(){const c=canvas.current;if(!c)return;const a=document.createElement("a");a.href=c.toDataURL("image/png");a.download="R6-SAMPLE-"+name+".png";a.click();}
 if(process.env.NEXT_PUBLIC_R6_TEST_MODE!=="true")return <main className="shell"><p>Local test tools are unavailable in this build.</p><Link href="/studios/">Return to studios</Link></main>;
 return <main className="ptg-main shell"><section className="hero"><h1>{name} Studio · Local sample workshop</h1><p><strong>R6 TEST ONLY.</strong> No login, network requests or shared assets. This lightweight workshop is not the protected editor and does not reproduce all of its features.</p><Link href={"/studios/?studio="+(flyer?"flyer":"megaframe")}>Open full authorized staging editor</Link></section>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(270px,1fr))",gap:16,alignItems:"start"}}>
 <section className="admin-card" style={{display:"grid",gap:12}}><section aria-label="Local project recovery"><h2>Local project</h2><p role="status">{localDraft.status}</p><button disabled={!localDraft.ready||localDraft.saving} onClick={()=>void localDraft.save()}>Save project</button> <button disabled={!localDraft.hasCurrent||localDraft.saving} onClick={()=>localDraft.restore()}>Restore saved draft</button> <button disabled={!localDraft.hasPrevious||localDraft.saving} onClick={()=>localDraft.restore(true)}>Restore previous version</button> <button disabled={localDraft.saving} onClick={()=>void localDraft.retrieveLatest()}>Retrieve latest</button>{!localDraft.ready&&localDraft.hasCurrent&&<button onClick={localDraft.startNew}>Start new draft</button>}</section><label>Title <input maxLength={60} value={title} onChange={e=>setTitle(e.target.value)}/></label>
 <label>Import local sample photos <input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e=>{void add(e.target.files);e.target.value="";}}/></label>
 <label>Columns <select value={columns} onChange={e=>setColumns(+e.target.value)}><option value={1}>One</option><option value={2}>Two</option></select></label>
 <label>Image fit <select value={fill?"fill":"fit"} onChange={e=>setFill(e.target.value==="fill")}><option value="fill">Fill</option><option value="fit">Fit</option></select></label>
 <label>Background <input type="color" value={background} onChange={e=>setBackground(e.target.value)}/></label><label>Border <input type="color" value={accent} onChange={e=>setAccent(e.target.value)}/></label>
 {photos.map((p,i)=><div key={i}>{p.name} <button disabled={busy||i===0} onClick={()=>setPhotos(v=>{const n=[...v];[n[i-1],n[i]]=[n[i],n[i-1]];return n;})}>Move up</button> <button disabled={busy} onClick={()=>setPhotos(v=>v.filter((_,j)=>i!==j))}>Remove</button></div>)}
 <button className="admin-button" disabled={busy} onClick={exportPhoto}>Export marked sample PNG</button><p role="status">{message}</p></section>
 <section className="admin-card"><canvas ref={canvas} width={1080} height={1080} style={{width:"100%",height:"auto"}} aria-label={name+" sample artwork preview"}/></section>
 </div></main>;
}
export default function LocalStudioPage(){return <Suspense fallback={<p>Opening local workshop…</p>}><LocalStudio/></Suspense>;}
