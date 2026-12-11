"use client";
import {useRef,useState} from "react";
import type {ComponentProps} from "react";
import Link from "next/link";
import type BatchImport from "./batch-import";
import {getPtgAppSessionId} from "@/lib/ptg/auth-client";
import {invokePtgData} from "@/lib/ptg/edge-api";
import {loadBatchEngine,normalizeSalesImportPayload,type SalesJob} from "@/lib/ptg/batch-import";

type Props=Pick<ComponentProps<typeof BatchImport>,"verifyPtg"|"verifySales">;
type Evidence={barcode:string;brand:string;category:string;sub_category:string;evidence:string};
type Counts={products:number;rows:number;brand_fields:number;category_fields:number;subcategory_fields:number};
type Review={scope:Awaited<ReturnType<Props["verifySales"]>>["scope"];rows:Evidence[];jobs:SalesJob[];counts:Counts;missing:number;conflicts:number};
const writes=process.env.NEXT_PUBLIC_PTG_ENABLE_BATCH_IMPORT_WRITES==="true";
const empty=():Counts=>({products:0,rows:0,brand_fields:0,category_fields:0,subcategory_fields:0});
const add=(a:Counts,b:Counts)=>{for(const key of Object.keys(a) as (keyof Counts)[]){if(!Number.isSafeInteger(b?.[key])||b[key]<0)throw Error("Invalid classification review count.");a[key]+=b[key];}};
const chunks=<T,>(items:T[],size=200)=>Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,(i+1)*size));
const msg=(e:unknown)=>e instanceof Error?e.message:"Classification review unavailable.";
export default function ClassificationRepair({verifyPtg,verifySales}:Props){
 const [sessionId]=useState(getPtgAppSessionId);
 const [review,setReview]=useState<Review>(),[busy,setBusy]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[confirmed,setConfirmed]=useState(false),[done,setDone]=useState(false),[started,setStarted]=useState(false);
 const lock=useRef(false);
 const [query,setQuery]=useState(""),[page,setPage]=useState(1);
 const matching=(review?.rows??[]).filter(row=>[row.barcode,row.brand,row.category,row.sub_category,row.evidence].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())));
 const pages=Math.max(1,Math.ceil(matching.length/50));
 const shownPage=Math.min(page,pages);
 async function authorize(scope?:Review["scope"]){
  await verifyPtg(sessionId);const access=await verifySales();
  if(scope&&JSON.stringify(access.scope)!==JSON.stringify(scope))throw Error("Sales Tracker scope changed. Reopen the review.");
  const c=await access.client.rpc("branchline_unified_inventory_v2_capability");
  if(c.error||c.data?.classification_fill_only!==true||c.data?.preserves_dependent_history!==true)throw Error("Protected classification repair is not installed. No product was changed.");
  return access;
 }
 async function scan(){
  if(lock.current||started&&!done)return;lock.current=true;setBusy("Checking current catalog and memo evidence…");setError("");setNotice("");setReview(undefined);setConfirmed(false);setDone(false);setStarted(false);setQuery("");setPage(1);
  try{
   const access=await authorize();const res=await access.client.rpc("branchline_missing_classification_codes");
   if(res.error||!Array.isArray(res.data)||res.data.length>20000||res.data.some((v:unknown)=>typeof v!=="string"))throw Error("Missing classification list unavailable.");
   const codes=res.data as string[], rows:Evidence[]=[],jobs:SalesJob[]=[];const counts=empty();let missing=0,conflicts=0,checked=0;
   for(const part of chunks(codes)){
    const current=await authorize(access.scope);
    const response=await invokePtgData("ptg-memos",{action:"classification-read",barcodes:part});
    const evidence=response.evidence as (Evidence&{status:string})[];
    if(!Array.isArray(evidence)||evidence.length!==part.length||new Set(evidence.map(v=>v.barcode)).size!==part.length||evidence.some(v=>!part.includes(v.barcode)||!["match","conflict","missing"].includes(v.status)))throw Error("Invalid memo evidence response.");
    missing+=evidence.filter(v=>v.status==="missing").length;conflicts+=evidence.filter(v=>v.status==="conflict").length;
    const matched=evidence.filter(v=>v.status==="match").map(({barcode,brand,category,sub_category,evidence})=>({barcode,brand,category,sub_category,evidence}));
    if(matched.length){
     const {data,error}=await current.client.rpc("branchline_classification_review",{p_items:matched,p_apply:false});if(error)throw Error(error.message);
     add(counts,data as Counts);
     if(Number(data.rows)>0){rows.push(...matched);jobs.push({label:"Classification repair · "+matched.length+" barcodes",rpc:"branchline_fill_missing_classifications",params:{p_items:matched},status:"pending"});}
    }
    checked+=part.length;setBusy("Checking "+checked+" / "+codes.length+" barcodes…");
   }
   await authorize(access.scope);
   setReview({scope:access.scope,rows,jobs,counts,missing,conflicts});
   setNotice("Review ready. No data was changed.");
  }catch(e){setError(msg(e));}finally{lock.current=false;setBusy("");}
 }
 async function save(){
  if(!writes||lock.current||!review?.jobs.length||!confirmed||done)return;
  lock.current=true;setBusy("Preparing durable classification receipts…");setError("");setNotice("");setStarted(true);
  try{
   const {engine}=await loadBatchEngine();
   const recovered=await engine.prepareDurableImportJobs(review.jobs,async(name,params)=>(await authorize(review.scope)).client.rpc(name,params),()=>false);
   const counts=empty();let n=0;
   for(const job of recovered.jobs){
    await engine.executeImportJobs([job],async(name,params,receipt)=>{
     if(!receipt)throw Error("Missing durable classification receipt.");
     return (await authorize(review.scope)).client.rpc("branchline_import_plan_step",{p_plan:receipt.plan,p_index:receipt.index,p_operation:name,p_payload:normalizeSalesImportPayload(params)});
    });
    if(job.status!=="done")throw Error("Classification receipt not confirmed.");
    add(counts,job.result as Counts);setBusy("Reconciled "+(++n)+" / "+recovered.jobs.length+" parts…");
   }
   setDone(true);setNotice("Confirmed: "+counts.rows+" branch product records updated; "+counts.brand_fields+" brands, "+counts.category_fields+" categories, "+counts.subcategory_fields+" subcategories filled. Existing prices and historical transactions were not modified by this writer.");
  }catch(e){setError(msg(e)+" Reconcile this same reviewed request before starting a different repair.");}finally{lock.current=false;setBusy("");setConfirmed(false);}
 }
 return <main className="ptg-main shell admin-shell">
 <section className="hero admin-hero"><p className="eyebrow">UNIFIED IMPORTER 2.0</p><h1>Repair missing Sales Tracker classifications</h1><p>Use already imported regular and kiosk workbook memos, without uploading them again. No price or restricted Subdealer information is transferred.</p></section>
 <section className="admin-card"><p>Exact barcode match; latest effective source date; agreeing brand and category only. A subcategory is supplied only by a matching Product Master record. Existing classifications, descriptions, prices, quantities, serials and historical sales are protected. Conflicts or absent evidence remain for manual review.</p>
 <Link href="/data-desk/">Return to Unified Importer</Link><p><button className="admin-button" type="button" onClick={()=>void scan()} disabled={!!busy||started&&!done}>Review existing memo classifications</button></p>
 {busy&&<p role="status">{busy}</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {review&&<><p><strong>{review.counts.rows.toLocaleString()} branch product rows eligible for repair</strong> across {review.scope.branches.map(b=>b.name).join(", ")}. Brand fields: {review.counts.brand_fields}; category fields: {review.counts.category_fields}; subcategory fields: {review.counts.subcategory_fields}.</p>
 <p>{review.missing} barcodes lack suitable memo evidence; {review.conflicts} have conflicting latest evidence. Matched products with existing incompatible classifications are not changed.</p>
 <p>Review source evidence. Write-time checks always protect existing values.</p><label>Search evidence <input type="search" value={query} onChange={event=>{setQuery(event.target.value);setPage(1);}}/></label><p>{matching.length} source candidates · Page {shownPage} of {pages} <button type="button" disabled={shownPage<=1} onClick={()=>setPage(shownPage-1)}>Previous</button> <button type="button" disabled={shownPage>=pages} onClick={()=>setPage(shownPage+1)}>Next</button></p><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Brand evidence</th><th>Category evidence</th><th>Subcategory evidence</th><th>Source</th></tr></thead><tbody>{matching.slice((shownPage-1)*50,shownPage*50).map(row=><tr key={row.barcode}><td>{row.barcode}</td><td>{row.brand}</td><td>{row.category}</td><td>{row.sub_category||"Not supplied"}</td><td>{row.evidence}</td></tr>)}</tbody></table></div>
 {!writes&&<p>Writes disabled pending controlled release.</p>}
 {writes&&review.jobs.length>0&&!done&&<><label><input type="checkbox" checked={confirmed} disabled={!!busy} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the evidence and authorize filling missing fields only.</label><p><button type="button" className="admin-button" disabled={!!busy||!confirmed} onClick={()=>void save()}>{started?"Reconcile same repair":"Apply reviewed classifications"}</button></p></>}</>}
 </section></main>;
}
