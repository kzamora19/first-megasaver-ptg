"use client";
import {useEffect,useState} from "react";
import {catalogSyncEvent,reconcileCatalog,type Result} from "@/lib/ptg/catalog-auto-sync-client";
export default function CatalogSyncNotice({controls=false}:{controls?:boolean}){
  const [result,setResult]=useState<Result>(),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const listener=(event:Event)=>setResult((event as CustomEvent<Result>).detail);
    window.addEventListener(catalogSyncEvent,listener);
    return ()=>window.removeEventListener(catalogSyncEvent,listener);
  },[]);
  if(!controls&&!result)return null;
  return <section className="admin-card" aria-label="Catalog synchronization" style={{margin:"8px 16px"}}>
    {controls&&<><strong>Cross-app product classification</strong><p>Reconcile missing brand, category, subcategory and standard SRP using verified saved references. Existing classifications, prices, inventory and serial numbers remain unchanged.</p>
      <button type="button" className="admin-button" disabled={busy} onClick={async()=>{setBusy(true);try{setResult(await reconcileCatalog());}finally{setBusy(false);}}}>{busy?"Checking saved catalog references…":"Synchronize all missing catalog fields"}</button></>}
    {!controls&&result&&<button type="button" onClick={()=>setResult(undefined)} aria-label="Dismiss synchronization notice" style={{float:"right"}}>×</button>}
    {result&&<div role="status"><strong>Catalog synchronization: </strong>{result.scanned} barcodes checked · {result.sales} Sales Tracker records · {result.ptg} PTG records · {result.srps} standard SRPs completed. {result.review} require more evidence.
      {result.errors.length>0&&<p>Synchronization incomplete. Original imports remain saved. {result.errors[0]} {result.errors.length>1?" ("+result.errors.length+" issues)":""} Open Data Desk to retry.</p>}</div>}
  </section>;
}
