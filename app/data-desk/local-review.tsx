"use client";
import {useRef,useState} from "react";
import Link from "next/link";
import {combineCatalogs,readCatalog,type CatalogRow} from "@/lib/ptg/catalog-pilot";
const megabyte=1024*1024;
export default function LocalCatalogReview() {
  const [files,setFiles]=useState<File[]>([]),[rows,setRows]=useState<CatalogRow[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const lock=useRef(false);
  async function review(sample=false){
    if(lock.current)return;lock.current=true;setBusy(true);setRows([]);setMessage("");
    try{
      const xlsx=await import("xlsx");
      if(sample){
        const book=xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(book,xlsx.utils.aoa_to_sheet([["Barcode","Description","Brand","Category","Subcategory"],["DEMO-0001","Sample fan","Sample Home","Small Appliance","Fan"],["DEMO-0002","Sample washer","Sample Home","Washer","Top Load"]]),"Products");
        setRows(readCatalog(book,xlsx));
      }else{
        if(!files.length||files.length>10||files.some(f=>!f.name.toLowerCase().endsWith(".xlsx")||f.size>10*megabyte)||files.reduce((n,f)=>n+f.size,0)>40*megabyte)throw Error("Choose up to 10 XLSX files, 10 MB each and 40 MB total.");
        const batches=[];
        for(const file of files)batches.push({name:file.name,rows:readCatalog(xlsx.read(await file.arrayBuffer(),{type:"array"}),xlsx)});
        setRows(combineCatalogs(batches));
      }
      setMessage("Local validation completed. No records were saved or sent.");
    }catch(e){setMessage(e instanceof Error?e.message:"Validation failed.");}finally{lock.current=false;setBusy(false);}
  }
  return <main className="ptg-main shell admin-shell"><section className="hero admin-hero"><h1>Data Desk · Local review</h1><p><strong>R6 TEST ONLY.</strong> No sign-in required. Review sample catalog files with the actual catalog validation rules; no account administration, publishing or database writes.</p><Link href="/data-desk/">Open authorized staging Data Desk</Link></section>
    <section className="admin-card"><h2>Catalog dry run</h2><p>Use synthetic files only. The workbook must have a Products sheet with Barcode, Description, Brand, Category and Subcategory.</p><button className="admin-button" disabled={busy} onClick={()=>void review(true)}>Review built-in sample</button><p><input type="file" accept=".xlsx" multiple disabled={busy} onChange={e=>{setFiles(Array.from(e.target.files??[]));setRows([]);setMessage("");}}/></p><button className="admin-button" disabled={busy||!files.length} onClick={()=>void review()}>Validate workbooks locally</button><p role="status">{busy?"Validating…":message}</p></section>
    {rows.length>0&&<section className="admin-card"><h2>{rows.length} valid sample products</h2><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Description</th><th>Brand</th><th>Category</th><th>Subcategory</th></tr></thead><tbody>{rows.slice(0,100).map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.description}</td><td>{r.brand}</td><td>{r.category}</td><td>{r.sub_category}</td></tr>)}</tbody></table></div></section>}
  </main>;
}

