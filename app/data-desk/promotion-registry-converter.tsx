"use client";

import { useMemo, useRef, useState } from "react";
import PromotionRegistryAdmin from "./promotion-registry-admin";
import { invokePtgData } from "@/lib/ptg/edge-api";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import { readPromotionPdfs, downloadPromotionWorkbook, downloadPromotionImportReport, type PromotionPdfOffer } from "@/lib/ptg/promotion-pdf-workbook";

type Scope = "all" | "selected" | "specific";
type Branch = {branch_code:string;branch_name:string};
type Job = {file_digest:string;filename:string;memo_number:string;campaign:string;product_count:number;state:string;attempts:number;result?:{added:number;skipped:number};error_message?:string;valid_from?:string;valid_to?:string;source_count?:number;exceptions?:{barcode:string;page:number|null;reason:string}[]};
type Batch = {batch_id:string;cancelled:boolean;reverted?:boolean;total:number;completed:number;failed:number;remaining:number;jobs:Job[]};
type Config = {campaign?:string;scope?:Scope;codes?:string[];excluded?:boolean};
const key = "branchline-promotion-registry-active-batch";
const dateFormat = new Intl.DateTimeFormat("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"});
function validDate(s:string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s+"T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s;
}
function displayDate(s:string) {return validDate(s)?dateFormat.format(new Date(s+"T00:00:00Z")):s||"—";}
function validMoney(n:number|null) {return n===null || (Number.isFinite(n)&&n>=0&&n<=9999999999.99&&Math.abs(n-Math.round(n*100)/100)<1e-8);}
function validate(offer:PromotionPdfOffer,start:string,end:string) {
 const from=offer.validFrom||start,to=offer.validTo||end;
 return [...offer.warnings,
   ...(!validDate(from)||!validDate(to)||to<from?["Confirm valid promotion dates."]:[]),
   ...(!offer.barcode.trim()||offer.barcode.length>80?["Invalid source barcode."]:[]),
   ...(!offer.description.trim()||offer.description.length>500?["Invalid source description."]:[]),
   ...(!offer.sourceExcerpt.trim()||offer.sourceExcerpt.length>4000||!Number.isInteger(offer.sourcePage)||offer.sourcePage<1?["Invalid source traceability."]:[]),
   ...(![offer.memoSrp,offer.cashPayment,offer.tagPrice,...offer.installments.map(t=>t.amount)].every(validMoney)?["Invalid printed price or precision."]:[]),
   ...(offer.installments.some(t=>!Number.isInteger(t.months)||t.months<1||t.months>120||t.amount<=0||!["monthly","total"].includes(t.basis))?["Invalid installment term."]:[]),
   ...(offer.tagPrice===null||offer.tagPrice<=0?["Confirm the Tag This amount; cash cannot substitute automatically."]:[])];
}
function toRow(o:PromotionPdfOffer,start:string,end:string) {
 return {barcode:o.barcode,description:o.description,brand:o.brand??"",category:o.category??"",
  valid_from:o.validFrom||start,valid_to:o.validTo||end,source_page:o.sourcePage,source_excerpt:o.sourceExcerpt,
  memo_srp:o.memoSrp,cash_price:o.cashPayment,tag_price:o.tagPrice,installments:o.installments,
  restrictions:o.remarks??""};
}
async function request(action:string,body:Record<string,unknown>={}) {
 const controller=new AbortController();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try {
  return await Promise.race([invokePtgData("ptg-memos",{action,...body},controller.signal),new Promise<never>((_,reject)=>{
   timer=setTimeout(()=>{controller.abort();reject(new Error("Connection timeout. Verify the batch receipt before continuing."));},45000);
  })]);
 } finally {if(timer)clearTimeout(timer);}
}
function asBatch(value:Record<string,unknown>):Batch {
 const b=value.batch as Batch|undefined;
 if(!b||typeof b.batch_id!=="string"||!Array.isArray(b.jobs)||!Number.isInteger(b.total))throw new Error("Invalid registry receipt. Verify batch status.");
 return b;
}
function statusLabel(state:string) {return ({ready:"Ready",imported:"Imported",already_imported:"Already imported",failed:"Failed",cancelled:"Cancelled",reverted:"Reverted"} as Record<string,string>)[state]??state;}
export default function PromotionRegistryConverter({verifyPtg}:{verifyPtg:(id:string)=>Promise<void>}) {
 const [sessionId]=useState(getPtgAppSessionId);
 const lock=useRef(false), stop=useRef(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [result,setResult]=useState<Awaited<ReturnType<typeof readPromotionPdfs>>>();
 const [branches,setBranches]=useState<Branch[]>([]),[config,setConfig]=useState<Record<string,Config>>({});
 const [campaign,setCampaign]=useState(""),[start,setStart]=useState(""),[end,setEnd]=useState("");
 const [confirmed,setConfirmed]=useState(false),[batch,setBatch]=useState<Batch>(),[batchId,setBatchId]=useState("");
 const [uncertain,setUncertain]=useState(false),[current,setCurrent]=useState("");
 const [revertReason,setRevertReason]=useState("");
 const [excluded,setExcluded]=useState<Set<string>>(new Set());
 const pendingManifest=useRef<{id:string;memos:unknown[]}|null>(null);
 const summary=useMemo(()=> (result?.memos??[]).map(m=>{
  const cfg=config[m.digest]??{},scope=cfg.scope??"all",codes=scope==="all"?[]:cfg.codes??[];
  const offers=(result?.offers??[]).filter(o=>o.fileDigest===m.digest&&!excluded.has(o.id));
  const errors=offers.flatMap(o=>validate(o,start,end).map(reason=>({offer:o,reason})));
  const bad=new Set(errors.map(x=>x.offer.id)), seen=new Map<string,{value:string;offer:PromotionPdfOffer}>(), ready:PromotionPdfOffer[]=[];
  for(const o of offers) {
   if(bad.has(o.id))continue;
   const id=JSON.stringify([o.sourcePage,o.barcode,o.sourceExcerpt]), value=JSON.stringify(toRow(o,start,end));
   const prior=seen.get(id);
   if(prior?.value===value)continue;
   if(prior!==undefined){errors.push({offer:o,reason:"Conflicting values for the same source row."},{offer:prior.offer,reason:"Conflicting values for the same source row."});bad.add(o.id);bad.add(prior.offer.id);continue;}
   seen.set(id,{value,offer:o});ready.push(o);
  }
  const name=(cfg.campaign??(campaign||m.suggestedCampaign)).trim().replace(/\s+/g," ").toUpperCase();
  const scopeValid=scope==="all"||(scope==="specific"?codes.length===1:codes.length>0);
  const nameValid=name.length<=80&&name!=="SUBDEALER";
  return {m,cfg,scope,codes,name,scopeValid,nameValid,errors,ready:ready.filter(o=>!bad.has(o.id)),selected:m.state==="read"&&!cfg.excluded};
 }),[result,config,campaign,start,end,excluded]);
 function patch(digest:string,next:Partial<Config>){setConfig(old=>({...old,[digest]:{...old[digest],...next}}));setConfirmed(false);}
 async function task(fn:()=>Promise<void>) {
  if(lock.current)return;
  lock.current=true;setBusy(true);setError("");
  try{await verifyPtg(sessionId);await fn();}
  catch(e){setError(e instanceof Error?e.message:"Registry operation failed.");}
  finally{lock.current=false;setBusy(false);setMessage("");setCurrent("");}
 }
 async function read(files:File[]) {
  if(!files.length||batchId||uncertain)return;
  await task(async()=>{
   if(files.length>250||files.some(f=>f.size>25*1024*1024||!/\.pdf$/i.test(f.name))||files.reduce((n,f)=>n+f.size,0)>160*1024*1024)throw new Error("Choose up to 250 PDFs, 25 MB each and 160 MB total.");
   setResult(undefined);setConfig({});setExcluded(new Set());setConfirmed(false);setMessage("Reading source PDFs…");
   const r=await readPromotionPdfs(files);setResult(r);
  });
 }
 async function refresh(id:string) {
  const next=asBatch(await request("registry-status",{batchId:id}));
  setBatch(next);setUncertain(false);return next;
 }
 async function processMemos(next:Batch) {
  stop.current=false;
  for(const job of next.jobs) {
   if(stop.current||next.cancelled)break;
   if(job.state!=="ready")continue;
   setCurrent(job.file_digest);setMessage("Importing "+job.filename+"…");
   try {
    next=asBatch(await request("registry-process",{batchId:next.batch_id,fileDigest:job.file_digest}));
    setBatch(next);
   } catch(e) {
    setUncertain(true);throw e;
   }
  }
  if(stop.current) {
   try{setBatch(asBatch(await request("registry-control",{batchId:next.batch_id,control:"cancel"})));}
   catch(e){setUncertain(true);throw e;}
  }
 }
 async function begin() {
  if(!confirmed||batchId||uncertain)return;
  const selected=summary.filter(s=>s.selected&&s.ready.length>0);
  if(!selected.length||selected.some(s=>!s.scopeValid||!s.nameValid))return;
  await task(async()=>{
   const id=crypto.randomUUID();
   const memos=selected.map(s=>({file_digest:s.m.digest,file:s.m.name,memo_number:s.m.memoNumber,campaign:s.name,
    applicability:s.scope,branch_codes:s.codes,offers:s.ready.map(o=>toRow(o,start,end)),source_count:s.m.rows,
    exceptions:[...s.errors.map(e=>({barcode:e.offer.barcode,page:e.offer.sourcePage,reason:e.reason})),...(result?.offers??[]).filter(o=>o.fileDigest===s.m.digest&&excluded.has(o.id)).map(o=>({barcode:o.barcode,page:o.sourcePage,reason:"Explicitly excluded during source review."}))]}));
   pendingManifest.current={id,memos};setBatchId(id);sessionStorage.setItem(key,id);
   try {
    const receipt=asBatch(await request("registry-create",{batchId:id,memos}));
    pendingManifest.current=null;setBatch(receipt);setConfirmed(false);
    await processMemos(receipt);
   } catch(e){setUncertain(true);throw e;}
  });
 }
 async function recover() {
  await task(async()=>{
   const id=batchId.trim()||sessionStorage.getItem(key)||"";
   if(!id)throw new Error("Enter the batch identifier.");
   setBatchId(id);
   try {await refresh(id);sessionStorage.setItem(key,id);pendingManifest.current=null;}
   catch(e){setUncertain(true);throw e;}
  });
 }
 async function retryCreate() {
  const manifest=pendingManifest.current;if(!manifest)return;
  await task(async()=>{
   try{const receipt=asBatch(await request("registry-create",{batchId:manifest.id,memos:manifest.memos}));
    pendingManifest.current=null;setBatch(receipt);setUncertain(false);setConfirmed(false);}
   catch(e){setUncertain(true);throw e;}
  });
 }
 async function resume() {
  if(!batch||batch.reverted||uncertain)return;
  await task(async()=>{
   try{const next=asBatch(await request("registry-control",{batchId:batch.batch_id,control:"resume"}));setBatch(next);await processMemos(next);}
   catch(e){setUncertain(true);throw e;}
  });
 }
 async function revertBatch() {
  if(!batch||batch.reverted||uncertain||!revertReason.trim())return;
  await task(async()=>{
   try{await request("registry-revert",{batchId:batch.batch_id,reason:revertReason.trim()});await refresh(batch.batch_id);setRevertReason("");}
   catch(e){setUncertain(true);throw e;}
  });
 }
 function exportReport() {
  downloadPromotionImportReport([["Memo","Source","Promotion","Period","Products","Registry status"],
   ...summary.map(s=>[s.m.memoNumber,s.m.name,s.name,[s.m.validFrom||start,s.m.validTo||end].map(displayDate).join(" to "),s.m.rows,statusLabel(batch?.jobs.find(j=>j.file_digest===s.m.digest)?.state??"ready")]),
   ...(summary.length?[]:(batch?.jobs??[]).map(j=>[j.memo_number,j.filename,j.campaign,[j.valid_from??"",j.valid_to??""].map(displayDate).join(" to "),j.source_count??j.product_count,statusLabel(j.state)]))],
   [["Destination","State"],["PTG","Pending consumer integration"],["Sales Tracker","Pending consumer integration"]],
   [["PDF","Page","Barcode","Issue"],...summary.flatMap(s=>s.errors.map(e=>[s.m.name,e.offer.sourcePage,e.offer.barcode,e.reason])),...(!summary.length?(batch?.jobs??[]).flatMap(j=>(j.exceptions??[]).map(e=>[j.filename,e.page??"",e.barcode,e.reason])):[])]);
 }
 const completed=batch?batch.completed+batch.failed:0;
 const pct=batch&&batch.total?Math.floor(completed/batch.total*100):0;
 return <main className="ptg-main">
  <h1>Promotion PDF Import 3.0</h1>
  <p>Central registry pilot · Import source offers once, with branch applicability. Production consumer integrations are not enabled by this screen.</p>
  <section className="admin-card">
   <label>Recover batch ID <input value={batchId} disabled={busy||!!batch} onChange={e=>setBatchId(e.target.value)}/></label>
   <button className="admin-button" disabled={busy} onClick={()=>void recover()}>Verify / recover batch</button>
   {uncertain&&pendingManifest.current&&<button disabled={busy} onClick={()=>void retryCreate()}>Retry identical batch creation</button>}
   {batch&&!batch.reverted&&!busy&&!uncertain&&(batch.remaining>0||batch.failed>0||batch.cancelled)&&<button className="admin-button" onClick={()=>void resume()}>Resume / retry pending memos</button>}
   {busy&&current&&<button onClick={()=>{stop.current=true;setMessage("Cancellation requested; completing the current memo safely…");}}>Cancel after current memo</button>}
   {batch&&!busy&&!uncertain&&(!batch.remaining||batch.reverted)&&<button onClick={()=>{sessionStorage.removeItem(key);setBatch(undefined);setBatchId("");setResult(undefined);pendingManifest.current=null;setConfirmed(false);}}>Start new review</button>}
   {batch&&!batch.reverted&&!busy&&!uncertain&&process.env.NEXT_PUBLIC_PTG_ENABLE_REGISTRY_REVERSION==="true"&&<details><summary>Authorized batch reversion</summary><p>Revoke only offers created by this batch. Shared offers and overrides require manual review.</p><label>Reason <textarea maxLength={1000} value={revertReason} onChange={e=>setRevertReason(e.target.value)}/></label><button disabled={!revertReason.trim()} onClick={()=>void revertBatch()}>Revert batch</button></details>}
   {uncertain&&<p role="alert">Verification required. Do not create a new batch while the previous outcome is unknown.</p>}
   {batch&&<div role="status"><progress value={completed} max={batch.total}/><p>{pct}% · {batch.completed} completed · {batch.failed} failed · {batch.remaining} remaining</p></div>}
   {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </section>
  <section className="admin-card">
   <fieldset disabled={busy||!!batchId||uncertain}>
    <legend>Source memos</legend><input type="file" accept=".pdf,application/pdf" multiple onChange={e=>void read(Array.from(e.target.files??[]))}/>
    <label>Batch promotion name <input maxLength={80} value={campaign} onChange={e=>{setCampaign(e.target.value);setConfirmed(false);}}/></label>
    <label>Fallback start date <input type="date" value={start} onChange={e=>{setStart(e.target.value);setConfirmed(false);}}/></label>
    <label>Fallback end date <input type="date" value={end} onChange={e=>{setEnd(e.target.value);setConfirmed(false);}}/></label>
    <button onClick={()=>void task(async()=>{const r=await request("registry-branches");setBranches(Array.isArray(r.branches)?r.branches as Branch[]:[]);})}>Load authorized branches</button>
   </fieldset>
   {result&&<button onClick={()=>downloadPromotionWorkbook(result.book)}>Download source review workbook</button>}
   {(result||batch)&&<button onClick={exportReport}>Download import report</button>}
   <div className="admin-table-wrap"><table className="admin-table">
    <thead><tr><th>Memo number</th><th>Period</th><th>Source PDF / Promotion</th><th>Products</th><th>PTG</th><th>Sales Tracker</th><th>Overall status</th></tr></thead>
    <tbody>{summary.map(s=>{
     const job=batch?.jobs.find(j=>j.file_digest===s.m.digest);
     const state=current===s.m.digest?"Importing":job?(["imported","already_imported"].includes(job.state)&&s.errors.length?"Partially imported":statusLabel(job.state)):s.m.state!=="read"?(s.m.state==="duplicate"?"Already imported":s.m.state==="failed"?"Failed":"Needs review"):!s.selected?"Excluded":s.ready.length?"Ready":"Needs review";
     return <tr key={s.m.id}><td>{s.m.memoNumber||"—"}</td><td>{displayDate(s.m.validFrom||start)} to {displayDate(s.m.validTo||end)}</td>
      <td><strong>{s.m.name}</strong><p>{s.name||s.m.suggestedCampaign||"Unnamed promotion"}</p>
       <details><summary>Applicability and source exceptions</summary>
        <fieldset disabled={busy||!!batchId||s.m.state!=="read"}>
         <label><input type="checkbox" checked={s.selected} onChange={e=>patch(s.m.digest,{excluded:!e.target.checked})}/> Include memo</label>
         <label>Promotion name <input maxLength={80} value={s.cfg.campaign??""} placeholder={campaign||s.m.suggestedCampaign} onChange={e=>patch(s.m.digest,{campaign:e.target.value||undefined})}/></label>
         <label>Applicability <select value={s.scope} onChange={e=>patch(s.m.digest,{scope:e.target.value as Scope,codes:[]})}><option value="all">All branches (including future branches)</option><option value="selected">Selected branches</option><option value="specific">Specific branch</option></select></label>
         {s.scope!=="all"&&branches.map(b=><label key={b.branch_code}><input type="checkbox" checked={s.codes.includes(b.branch_code)} onChange={e=>patch(s.m.digest,{codes:e.target.checked?(s.scope==="specific"?[b.branch_code]:[...s.codes,b.branch_code]):s.codes.filter(c=>c!==b.branch_code)})}/>{b.branch_name}</label>)}
         {!s.scopeValid&&<p>Load and select the required branches.</p>}
        </fieldset>
        {s.m.issue&&<p>{s.m.issue}</p>}{s.errors.map((e,i)=><p key={i}>{e.offer.barcode} · page {e.offer.sourcePage} · {e.reason}</p>)}
        {s.ready.length>0&&<details><summary>Review valid source rows</summary>{s.ready.map(o=><label key={o.id}><input type="checkbox" checked={!excluded.has(o.id)} disabled={busy||!!batchId} onChange={e=>{const next=new Set(excluded);if(e.target.checked)next.delete(o.id);else next.add(o.id);setExcluded(next);setConfirmed(false);}}/>{o.barcode} · {o.description} · Tag {o.tagPrice} · Cash {o.cashPayment??"—"}</label>)}</details>}
        {result?.offers.filter(o=>o.fileDigest===s.m.digest&&excluded.has(o.id)).map(o=><label key={o.id}><input type="checkbox" disabled={busy||!!batchId} checked={false} onChange={()=>{const next=new Set(excluded);next.delete(o.id);setExcluded(next);setConfirmed(false);}}/> Restore excluded {o.barcode}</label>)}
       </details></td>
      <td>{s.m.rows}<small> · {s.ready.length} ready</small></td><td>Pending destination</td><td>Pending destination</td>
      <td>{state}{job?.error_message&&<p>{job.error_message}</p>}</td></tr>;
    })}{!summary.length&&batch?.jobs.map(j=><tr key={j.file_digest}><td>{j.memo_number}</td><td>{displayDate(j.valid_from??"")} to {displayDate(j.valid_to??"")}</td><td>{j.filename}<br/>{j.campaign}{!!j.exceptions?.length&&<details><summary>Source exceptions</summary>{j.exceptions.map((e,i)=><p key={i}>{e.barcode} · page {e.page??"—"} · {e.reason}</p>)}</details>}</td><td>{j.source_count??j.product_count}</td><td>Pending destination</td><td>Pending destination</td><td>{statusLabel(j.state)}{j.error_message&&<p>{j.error_message}</p>}</td></tr>)}</tbody>
   </table></div>
   {summary.some(s=>s.selected&&s.ready.length)&&!batchId&&<p><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the valid offers, excluded rows and applicability. Exceptions are not imported.</label> <button className="admin-button" disabled={busy||!confirmed||summary.some(s=>s.selected&&(!s.scopeValid||!s.nameValid))} onClick={()=>void begin()}>Import once to registry</button></p>}
  </section>
  <PromotionRegistryAdmin verifyPtg={verifyPtg} disabled={busy||uncertain}/>
 </main>;
}
