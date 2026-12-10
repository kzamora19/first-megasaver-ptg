"use client";
import {useRef,useState} from "react";
import type {ComponentProps} from "react";
import BatchImport from "./batch-import";
import PromotionPdfConverter from "./promotion-pdf-converter";
import SubdealerMemoImporter from "@/app/price-memos/subdealer/subdealer-memo-importer";
import {reviewIntake,groupIntake,restrictedMemoHint,type IntakeRow,type SourceRoute} from "@/lib/ptg/unified-source-intake";

type Props=Pick<ComponentProps<typeof BatchImport>,"verifyPtg"|"verifySales">;
export default function UnifiedSourceIntake({verifyPtg,verifySales}:Props){
 const [rows,setRows]=useState<IntakeRow[]>([]);
 const [groups,setGroups]=useState<ReturnType<typeof groupIntake>>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[confirmed,setConfirmed]=useState(false);
 const lock=useRef(false);
 const publishing=useRef(false);
 function acquireWrite(){if(publishing.current)throw Error("Another destination is publishing. Finish that request first.");publishing.current=true;return ()=>{publishing.current=false;};}
 async function inspect(files:File[]){
   if(lock.current||groups||!files.length)return;
   lock.current=true;setBusy(true);setRows([]);setError("");setConfirmed(false);
   try{setRows(await reviewIntake(files));}catch(e){setError(e instanceof Error?e.message:"Source review failed.");}
   finally{lock.current=false;setBusy(false);}
 }
 function route(){
   if(!confirmed||lock.current||groups)return;
   try{setGroups(groupIntake(rows));setError("");}
   catch(e){setError(e instanceof Error?e.message:"Source routing failed.");}
 }
 return <>
  <main className="ptg-main">
   <h1>Unified Importer 2.0</h1>
   <section className="admin-card">
    <h2>1. Select original source files</h2>
    <p>Upload Excel, CSV and PDF files together. Identical files are recognized by their content. Confirm PDF destinations before opening the appropriate validated review tools.</p>
    {!groups&&<label className="upload-drop"><input type="file" accept=".xlsx,.xls,.xlsm,.csv,.pdf" multiple disabled={busy} onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value="";void inspect(files);}}/><strong>Choose original sources</strong><span>Up to 80 files · 20 MB each · 160 MB combined</span></label>}
    {busy&&<p role="status">Checking source identities…</p>}
    {error&&<p role="alert">{error}</p>}
    {!!rows.length&&<div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>File</th><th>Destination review</th><th>Status</th></tr></thead><tbody>{rows.map((row,index)=><tr key={row.file.name}><td>{row.file.name}</td><td>{row.error||row.duplicateOf?"—":/\.pdf$/i.test(row.file.name)?<select aria-label={"Route "+row.file.name} disabled={!!groups||restrictedMemoHint(row.file.name)} value={row.route} onChange={e=>{setConfirmed(false);setRows(current=>current.map((v,i)=>i===index?{...v,route:e.target.value as SourceRoute|""}:v));}}><option value="">Confirm PDF type</option><option value="promotion">Shared promotion PDF</option><option value="subdealer">Restricted Subdealer PDF</option></select>:"Workbook / CSV"}</td><td>{row.error??(row.duplicateOf?"Identical to "+row.duplicateOf:groups?"Routed":row.route?"Ready to review":"Choose route")}</td></tr>)}</tbody></table></div>}
    {!groups&&rows.length>0&&<><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I verified the PDF types and destinations, including restricted Subdealer prices.</label><p><button type="button" className="admin-button" disabled={busy||!confirmed||rows.some(r=>!r.duplicateOf&&(!!r.error||!r.route))} onClick={route}>Open destination reviews</button></p></>}
    {groups&&<p role="status">Sources locked for this review. Each destination must be reviewed and confirmed separately; no source has been published by routing. To begin another batch, first finish or reconcile all destination results, then reopen Data Desk.</p>}
    <p>Existing individual importers remain available. Unsupported files must be removed by selecting a corrected source set before routing.</p>
    {!groups&&<p><a href="?mode=workbook">Workbook / CSV importer</a>{" · "}<a href="?mode=promotion-pdf">Promotion PDF importer</a>{" · "}<a href="?mode=subdealer">Subdealer importer</a>{" · "}<a href="?mode=catalog">Catalog comparison</a>{" · "}<a href="?mode=classification-repair">Repair missing Sales Tracker classifications from existing memos</a></p>}
   </section>
  </main>
  {groups?.workbook.length?<BatchImport verifyPtg={verifyPtg} verifySales={verifySales} intakeFiles={groups.workbook} acquireWrite={acquireWrite}/>:null}
  {groups?.promotion.length?<PromotionPdfConverter verifyPtg={verifyPtg} verifySales={verifySales} intakeFiles={groups.promotion} acquireWrite={acquireWrite}/>:null}
  {groups?.subdealer.length?<main className="ptg-main"><SubdealerMemoImporter intakeFiles={groups.subdealer} verifyPtg={verifyPtg} acquireWrite={acquireWrite}/></main>:null}
 </>;
}
