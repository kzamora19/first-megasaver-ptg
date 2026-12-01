"use client";
import {useEffect,useRef,useState} from "react";
import {initialDesign,validDesign,type Design} from "./editor";
import {templates,layouts} from "@/lib/ptg/megapost-artwork.mjs";
type Template=keyof typeof templates;
type Layout=keyof typeof layouts|"custom";
type CanvasSize=readonly [number,number];
export type CustomTemplate={version:1;id:string;name:string;baseTemplate:Template;layout:Layout;customSize?:CanvasSize;design:Design};
type SharedTemplate={id:string;name:string;scope:"branch"|"company";revision:number;can_edit:boolean};
type Props={legacyScope:string;sharedBranch:string;canPublishCompany:boolean;cloud:(operation:string,fields?:Record<string,unknown>)=>Promise<unknown>;scope:string;baseTemplate:Template;design:Design;layout:Layout;customSize:CanvasSize;onApply:(record:CustomTemplate,unsaved?:boolean)=>void;onPreview:(record:CustomTemplate)=>Promise<string>};
const maxTemplates=30;
function validRecord(value:unknown):value is CustomTemplate{
 const v=value as CustomTemplate;
 return !!v&&v.version===1&&typeof v.id==="string"&&/^[-a-f0-9]{36}$/.test(v.id)&&typeof v.name==="string"&&v.name.trim().length>0&&v.name.length<=80&&Object.hasOwn(templates,v.baseTemplate)&&(v.layout==="custom"?Array.isArray(v.customSize)&&v.customSize.length===2&&v.customSize.every(n=>Number.isInteger(n)&&n>=480&&n<=2160):Object.hasOwn(layouts,v.layout))&&validDesign(v.design);
}
function sanitize(v:CustomTemplate):CustomTemplate{
 // Store only reusable design data. Never store a product, offer, branch contact or memo.
 return {version:1,id:v.id,name:v.name.trim(),baseTemplate:v.baseTemplate,layout:v.layout,customSize:v.customSize,design:structuredClone({...v.design,textEditing:v.design.textEditing?{...v.design.textEditing,offer:undefined}:undefined})};
}
function database(){return new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open("megapost-custom-templates-v1",1);request.onupgradeneeded=()=>request.result.createObjectStore("libraries");request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(Error("Template storage unavailable."));});}
async function access(scope:string,records?:CustomTemplate[]){
 const db=await database();
 try{return await new Promise<CustomTemplate[]>((resolve,reject)=>{const tx=db.transaction("libraries",records?"readwrite":"readonly"),store=tx.objectStore("libraries"),req=records?store.put(records,scope):store.get(scope);let result:CustomTemplate[]=[];req.onsuccess=()=>{if(!records&&Array.isArray(req.result))result=req.result.filter(validRecord).map(sanitize);};tx.oncomplete=()=>resolve(records??result);tx.onerror=()=>reject(Error("Could not access template library."));tx.onabort=()=>reject(Error("Template storage was cancelled."));});}finally{db.close();}
}
async function loadLibrary(scope:string,legacyScope:string){
 if(!legacyScope||legacyScope===scope)return access(scope);
 const db=await database();
 try{return await new Promise<CustomTemplate[]>((resolve,reject)=>{
  const tx=db.transaction("libraries","readwrite"),store=tx.objectStore("libraries"),key=JSON.stringify(["migrated",scope,legacyScope]);
  let result:CustomTemplate[]=[];
  const current=store.get(scope);
  current.onsuccess=()=>{result=Array.isArray(current.result)?current.result.filter(validRecord).map(sanitize):[];
   const marker=store.get(key);
   marker.onsuccess=()=>{if(marker.result)return;const prior=store.get(legacyScope);
    prior.onsuccess=()=>{const known=new Set(result.map(r=>r.id));const old=Array.isArray(prior.result)?prior.result.filter(validRecord).map(sanitize):[];
     for(const record of old){if(!known.has(record.id)){result.push(record);known.add(record.id);}}
     store.put(result,scope);store.put(true,key);
    };
   };
  };
  tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(Error("Could not load previous templates."));tx.onabort=()=>reject(Error("Template migration was cancelled."));
 });}finally{db.close();}
}
async function background(file:File){
 if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>15*1024*1024)throw Error("Choose PNG, JPG or WebP up to 15 MB.");
 const url=URL.createObjectURL(file);
 try{const image=await new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error("Invalid artwork image."));i.src=url;});
  if(image.naturalWidth*image.naturalHeight>30000000)throw Error("Artwork exceeds 30 megapixels.");
  const canvas=document.createElement("canvas"),f=Math.min(1,2160/Math.max(image.naturalWidth,image.naturalHeight));canvas.width=Math.max(1,Math.round(image.naturalWidth*f));canvas.height=Math.max(1,Math.round(image.naturalHeight*f));const ctx=canvas.getContext("2d");if(!ctx)throw Error("Image editing unavailable.");ctx.imageSmoothingQuality="high";ctx.drawImage(image,0,0,canvas.width,canvas.height);let src=canvas.toDataURL("image/webp",.94);if(src.length>2800000)src=canvas.toDataURL("image/webp",.78);if(src.length>2800000)throw Error("Artwork is too large after compression.");return {src,width:image.naturalWidth,height:image.naturalHeight};
 }finally{URL.revokeObjectURL(url);}
}
function download(record:CustomTemplate){const url=URL.createObjectURL(new Blob([JSON.stringify(record)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=record.name.replace(/[^a-z0-9_-]+/gi,"-")+".megapost-template.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function TemplateManager({scope,legacyScope,sharedBranch,baseTemplate,design,layout,customSize,onApply,onPreview,cloud,canPublishCompany}:Props){
 const [records,setRecords]=useState<CustomTemplate[]>([]),[name,setName]=useState(""),[status,setStatus]=useState(""),[ready,setReady]=useState(""),[busy,setBusy]=useState(false),[search,setSearch]=useState(""),[previews,setPreviews]=useState<Record<string,string>>({});
 const uploadInput=useRef<HTMLInputElement>(null),backupInput=useRef<HTMLInputElement>(null);
 const scopeRef=useRef(scope),branchRef=useRef(sharedBranch),lock=useRef(false);scopeRef.current=scope;branchRef.current=sharedBranch;
 const [sectionOpen,setSectionOpen]=useState(true);
 const [shared,setShared]=useState<SharedTemplate[]>([]),[sharedStatus,setSharedStatus]=useState(""),[sharedBusy,setSharedBusy]=useState(false);
 const cloudLock=useRef(false);
 useEffect(()=>{setShared([]);setSharedStatus("");},[scope,sharedBranch]);
 useEffect(()=>{let active=true;setReady("");setRecords([]);setPreviews({});setStatus("");if(scope)void loadLibrary(scope,legacyScope).then(rows=>{if(active){setRecords(rows);setReady(scope);}}).catch(e=>{if(active)setStatus(e.message);});return()=>{active=false;};},[scope,legacyScope]);
 useEffect(()=>{let active=true;void Promise.allSettled(records.map(async r=>[r.id,await onPreview(r)] as const)).then(results=>{if(active)setPreviews(Object.fromEntries(results.flatMap(result=>result.status==="fulfilled"?[result.value]:[])));});return()=>{active=false;};},[records]); // Preview only when the library changes.
 const enabled=!!scope&&ready===scope&&!busy;
 const sharedEnabled=enabled&&!!sharedBranch&&!sharedBusy;
 const sameCloudScope=()=>scopeRef.current===scope&&branchRef.current===sharedBranch;
 async function mutate(fn:()=>Promise<CustomTemplate[]>|CustomTemplate[],message:string){
  if(!enabled||lock.current)return;lock.current=true;setBusy(true);setStatus("");
  try{const next=await fn();if(next.length>maxTemplates&&next.length>records.length)throw Error("Template limit is 30. Delete an old template first.");if(scopeRef.current!==scope)throw Error("Account or branch changed.");await access(scope,next);if(scopeRef.current===scope){setRecords(next);setStatus(message);}}catch(e){if(scopeRef.current===scope)setStatus(e instanceof Error?e.message:"Template operation failed.");}finally{lock.current=false;setBusy(false);}
 }
 const create=(title:string,d:Design):CustomTemplate=>{const record:CustomTemplate={version:1,id:crypto.randomUUID(),name:title.trim(),baseTemplate,layout,customSize,design:structuredClone({...d,customTemplateId:undefined})};if(!validRecord(record))throw Error("Enter a template name and valid design.");return sanitize(record);};
 async function sharedList(){const result=await cloud("list");if(!Array.isArray(result))throw Error("Shared templates unavailable.");if(sameCloudScope())setShared(result.filter(r=>r&&typeof r.id==="string"&&typeof r.name==="string"&&["branch","company"].includes(r.scope)&&Number.isInteger(r.revision)&&typeof r.can_edit==="boolean") as SharedTemplate[]);}
 async function runCloud(action:()=>Promise<void>,message:string){if(!sharedEnabled||cloudLock.current)return;cloudLock.current=true;setSharedBusy(true);setSharedStatus("");try{await action();if(sameCloudScope())setSharedStatus(message);}catch(e){if(sameCloudScope())setSharedStatus(e instanceof Error?e.message:"Shared template operation failed.");}finally{cloudLock.current=false;setSharedBusy(false);}}
 async function sharedDocument(r:SharedTemplate){if(!sameCloudScope())throw Error("Branch changed. Refresh the shared library.");const result=await cloud("get",{id:r.id}) as {document?:unknown};if(!sameCloudScope())throw Error("Branch changed. Refresh the shared library.");if(!validRecord(result?.document))throw Error("Shared template document is invalid.");return sanitize({...result.document,id:r.id,name:r.name});}
 async function publish(r:CustomTemplate,visibility:"branch"|"company"){await runCloud(async()=>{await cloud("save",{scope:visibility,title:r.name,document:r});await sharedList();},"Template published to "+visibility+" library.");}
 async function updateShared(r:SharedTemplate){await runCloud(async()=>{const doc=create(r.name,design);await cloud("save",{id:r.id,scope:r.scope,title:r.name,revision:r.revision,document:{...doc,id:r.id}});await sharedList();},"Shared template updated.");}
 const title=()=>name.trim()||records.find(r=>r.id===design.customTemplateId)?.name||"Untitled template";
 const blank=():Design=>({...structuredClone(initialDesign),headline:"SPECIAL PROMOTION",subtitle:""});
 async function openDraft(make:()=>Promise<CustomTemplate>|CustomTemplate){
  if(!enabled||lock.current)return;lock.current=true;setBusy(true);setStatus("");
  try{const record=await make();if(!validRecord(record))throw Error("Invalid template artwork or canvas size.");if(scopeRef.current!==scope)return;setName(record.name);onApply(record,true);}catch(e){if(scopeRef.current===scope)setStatus(e instanceof Error?e.message:"Could not open template.");}finally{lock.current=false;setBusy(false);}
 }
 async function artworkDraft(file:File){
  const ext=file.name.split(".").pop()?.toLowerCase()??"",mimes:Record<string,string>={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp"};
  const artwork=["image/png","image/jpeg","image/webp"].includes(file.type)?file:Object.hasOwn(mimes,ext)?new File([file],file.name,{type:mimes[ext]}):file;
  const {src,width,height}=await background(artwork);
  const factor=Math.min(2160/Math.max(width,height),Math.max(1,480/Math.min(width,height)));
  const size:CanvasSize=[Math.min(2160,Math.max(480,Math.round(width*factor))),Math.min(2160,Math.max(480,Math.round(height*factor)))];
  // Complete uploaded campaign artwork supplies its own static branding.
  const d:Design={...blank(),backgroundArtwork:src,layerOptions:{logo:{hidden:true},headline:{hidden:true},subtitle:{hidden:true}}};
  return {...create(file.name.replace(/\.[^.]+$/,"").trim().slice(0,80)||"Uploaded artwork",d),layout:"custom" as const,customSize:size};
 }
 async function restoreBackup(file:File){
  if(file.size>3*1024*1024)throw Error("Template file exceeds 3 MB.");let v:unknown;try{v=JSON.parse(await file.text());}catch{throw Error("Invalid MegaPost template backup. Select a .json file, or use Upload template for an image.");}
  if(!validRecord(v))throw Error("Invalid MegaPost template backup.");return sanitize({...v,id:crypto.randomUUID()});
 }
 function saveTemplate(){
  const existing=records.find(r=>r.id===design.customTemplateId&&r.name===title());
  const record=create(title(),design);
  if(existing)record.id=existing.id;else if(design.customTemplateId&&!records.some(r=>r.id===design.customTemplateId))record.id=design.customTemplateId;
  void mutate(()=>existing?records.map(r=>r.id===existing.id?record:r):[...records,record],"Template saved.");
 }
 return <section className="mp-custom-templates" aria-label="Custom templates">
 <div className="mp-template-dialog-header"><h2>Custom templates ({records.length}/{maxTemplates})</h2><button type="button" onClick={()=>setSectionOpen(!sectionOpen)} aria-expanded={sectionOpen}>{sectionOpen?"Collapse":"Expand"}</button></div>
 {sectionOpen&&<>
 <p>Personal templates are saved on this device for your account. Create, upload and edit templates without selecting a branch. Download a file to transfer it, or publish it to the shared library.</p>
 <div className="mp-row">
 <button type="button" className="admin-button" disabled={!enabled} onClick={()=>uploadInput.current?.click()}>+ Upload template</button>
 <button type="button" disabled={!enabled} onClick={saveTemplate}>Save template</button>
 <button type="button" disabled={!enabled} onClick={()=>void openDraft(()=>create(title(),blank()))}>Create blank template</button>
 <button type="button" disabled={!enabled} onClick={()=>backupInput.current?.click()}>Restore backup</button>
 </div>
 <input hidden ref={uploadInput} aria-label="Upload template artwork" type="file" accept="image/png,image/jpeg,image/webp" disabled={!enabled} onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void openDraft(()=>artworkDraft(file));}}/>
 <input hidden ref={backupInput} aria-label="Restore template backup" type="file" accept=".json,application/json" disabled={!enabled} onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void openDraft(()=>restoreBackup(file));}}/>
 <label>Template name <input value={name} maxLength={80} onChange={e=>setName(e.target.value)} placeholder="Template name (filename by default)"/></label>
 <small>Upload an image to open it directly on the canvas. Adjust the editable product, description, price, period and footer layers, then reopen Templates and click Save template. Existing artwork supplies the logo and headline by default; enable these editable layers if needed. Restore backup is for MegaPost JSON files.</small>
 <label>Find custom templates <input value={search} onChange={e=>setSearch(e.target.value)}/></label>
 {status&&<p role="status">{status}</p>}
 {!scope&&<p>Sign in to create custom templates.</p>}
 <div className="mp-custom-template-grid">{records.filter(r=>r.name.toLowerCase().includes(search.toLowerCase())).map(r=><article key={r.id} className="mp-custom-template-card"><button type="button" disabled={!enabled} aria-label={"Apply "+r.name} aria-pressed={design.customTemplateId===r.id} onClick={()=>{setName(r.name);onApply(r);}}>{previews[r.id]||r.design.backgroundArtwork?<img src={previews[r.id]||r.design.backgroundArtwork} alt="" className="mp-artwork-thumb"/>:<span className="mp-template-thumb" style={{background:r.design.background,borderColor:r.design.accent}}>{r.design.headline}</span>}<strong>{r.name}</strong></button><div className="mp-row">
 <button type="button" disabled={!enabled} onClick={()=>{const next=window.prompt("Rename template",r.name)?.trim();if(next&&next.length<=80)void mutate(()=>records.map(item=>item.id===r.id?{...item,name:next}:item),"Template renamed.");}}>Rename</button>
 <button type="button" disabled={!enabled} onClick={()=>void mutate(()=>[...records,{...r,id:crypto.randomUUID(),name:(r.name+" copy").slice(0,80)}],"Template duplicated.")}>Duplicate</button>
 <button type="button" disabled={!enabled||design.customTemplateId!==r.id} onClick={()=>void mutate(()=>records.map(item=>item.id===r.id?{...create(r.name,design),id:r.id}:item),"Saved template updated from current design.")}>Update</button>
 <button type="button" disabled={!enabled} onClick={()=>download(r)}>Download</button>
 <button type="button" disabled={!sharedEnabled} onClick={()=>void publish(r,"branch")}>Publish to branch</button>
 {canPublishCompany&&<button type="button" disabled={!sharedEnabled} onClick={()=>void publish(r,"company")}>Publish company-wide</button>}
 <button type="button" disabled={!enabled} onClick={()=>{if(window.confirm("Delete template "+r.name+"? Existing posts are not affected."))void mutate(()=>records.filter(item=>item.id!==r.id),"Template deleted.");}}>Delete</button>
 </div></article>)}</div></>}
 <section aria-label="Shared templates" className="mp-custom-templates">
 <div className="mp-template-dialog-header"><h2>Branch & company templates</h2><button type="button" disabled={!sharedEnabled} onClick={()=>void runCloud(sharedList,"Shared library refreshed.")}>Refresh shared templates</button></div>
 {!sharedBranch&&<p>Select a branch in Product Lookup only when you want to access or publish shared templates.</p>}
 <small>Branch templates are available to authorized users in the same branch. Only System Admins can publish or manage company-wide templates. Personal copies remain editable.</small>
 {sharedStatus&&<p role="status">{sharedStatus}</p>}
 <div className="mp-custom-template-grid">{shared.map(r=><article className="mp-custom-template-card" key={r.id}><strong>{r.name}</strong><small>{r.scope==="company"?"Company":"Branch"} · r{r.revision}</small><div className="mp-row">
 <button type="button" disabled={!sharedEnabled} onClick={()=>void runCloud(async()=>{const doc=await sharedDocument(r);if(sameCloudScope())onApply(doc);},"Shared template applied.")}>Apply</button>
 <button type="button" disabled={!sharedEnabled} onClick={()=>void mutate(async()=>[...records,{...await sharedDocument(r),id:crypto.randomUUID()}],"Shared template copied to personal library.")}>Copy to personal</button>
 {r.can_edit&&<><button type="button" disabled={!sharedEnabled||design.customTemplateId!==r.id} onClick={()=>void updateShared(r)}>Update</button><button type="button" disabled={!sharedEnabled} onClick={()=>{const next=window.prompt("Rename shared template",r.name)?.trim();if(next&&next.length<=80)void runCloud(async()=>{const doc=await sharedDocument(r);await cloud("save",{id:r.id,scope:r.scope,title:next,revision:r.revision,document:{...doc,name:next}});await sharedList();},"Shared template renamed.");}}>Rename</button><button type="button" disabled={!sharedEnabled} onClick={()=>{if(window.confirm("Delete this shared template? Existing posts are not affected."))void runCloud(async()=>{await cloud("delete",{id:r.id,revision:r.revision});await sharedList();},"Shared template deleted.");}}>Delete</button></>}
 </div></article>)}</div></section>
 </section>;
}
