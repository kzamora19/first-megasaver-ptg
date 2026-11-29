"use client";
import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {invokePtgAuth,type EdgeAuthResponse,getPtgAppSessionId} from "@/lib/ptg/auth-client";
import {invokePtgData} from "@/lib/ptg/edge-api";

type Account=NonNullable<EdgeAuthResponse["account"]>;
type Offer={offer_id:string;memo_id:string;barcode:string;description:string;campaign:string;tag_price:number|null;valid_from:string;valid_to:string;source_file:string;source_page:number;price_conflict:boolean};
const enabled=process.env.NEXT_PUBLIC_PTG_ENABLE_MEGAPOST_STUDIO==="true";
const priceFormatter=new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP",minimumFractionDigits:2});
function allowed(a:Account|undefined) {return !!a&&!a.mustChangePassword&&(a.role==="SYSTEM_ADMIN"||a.role==="BRANCH_ADMIN"||(a.role==="BRANCH_USER"&&a.legacyRole.trim().toUpperCase()==="TEAM LEADER"));}
const date=(s:string)=>{const d=new Date(s+"T00:00:00Z");return Number.isFinite(d.getTime())?d.toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"}):"Verify period";};
export default function MegaPostStudio(){
 const [account,setAccount]=useState<Account>(),[checking,setChecking]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [branch,setBranch]=useState(""),[barcode,setBarcode]=useState(""),[offers,setOffers]=useState<Offer[]>([]);
 const [selected,setSelected]=useState(""),[price,setPrice]=useState(""),[contact,setContact]=useState(""),[location,setLocation]=useState("");
 const [approved,setApproved]=useState(false),[caption,setCaption]=useState("");
 const lock=useRef(false),session=useRef("");
 useEffect(()=>{
  if(!enabled){setChecking(false);return;}
  let active=true;
  session.current=getPtgAppSessionId();
  void invokePtgAuth("session").then(r=>{
   if(active&&allowed(r.account)){setAccount(r.account);setBranch(r.account?.branchCode??"");setLocation(r.account?.branchName??"");}
   else if(active)setMessage("Studio access requires an active Team Leader or higher account.");
  }).catch(()=>{if(active)setMessage("Sign in to PTG to open MegaPost.");}).finally(()=>{if(active)setChecking(false);});
  return()=>{active=false;};
 },[]);
 const offer=offers.find(o=>o.offer_id===selected);
 const numeric=Number(price), validPrice=/^\d{1,10}(?:\.\d{1,2})?$/.test(price.trim())&&Number.isFinite(numeric)&&numeric>0&&numeric<=9999999999.99;
 function resetDraft(){setApproved(false);setCaption("");}
 async function lookup(){
  if(lock.current||!barcode.trim()||!branch.trim())return;
  lock.current=true;setBusy(true);setMessage("");setOffers([]);setSelected("");setPrice("");resetDraft();
  try{
   const response=await invokePtgAuth("session");
   if(!allowed(response.account)||session.current!==getPtgAppSessionId())throw Error("Studio authorization changed. Reopen the workspace.");
   const data=await invokePtgData("ptg-products",{action:"megapost-candidates",barcode:barcode.trim(),branchCode:branch.trim()},AbortSignal.timeout(20000));
   if(!Array.isArray(data.offers)||data.preview!==true)throw Error("Invalid registry receipt.");
   setOffers(data.offers as Offer[]);setMessage(data.offers.length?"Choose an active source offer and verify the advertising price separately.":"No active offer matches this exact barcode and branch.");
  }catch(e){setMessage(e instanceof Error?e.message:"Offer lookup failed.");}
  finally{lock.current=false;setBusy(false);}
 }
 function generate(){
  if(!offer||offer.price_conflict||!validPrice||!approved)return;
  const lines=[offer.campaign||"Special promotion",offer.description,
   "Advertised price: "+priceFormatter.format(numeric),
   "Promo period: "+date(offer.valid_from)+" to "+date(offer.valid_to),
   ...(location.trim()?["Available at "+location.trim()]:[]),
   ...(contact.trim()?["For inquiries: "+contact.trim()]:[]),
   "Subject to confirmed product availability and applicable promotion terms."];
  setCaption(lines.join("\n\n"));
 }
 if(!enabled)return <main className="shell"><section className="panel"><h1>MegaPost Studio</h1><p>This development module is not enabled.</p><Link href="/studios/">Back to Creative Studios</Link></section></main>;
 if(checking)return <main className="shell"><p role="status">Checking Studio authorization…</p></main>;
 if(!account)return <main className="shell"><section className="panel"><p role="alert">{message}</p><Link href="/login/">Return to PTG login</Link></section></main>;
 return <main className="shell">
  <section className="hero"><h1>MegaPost Studio</h1><p>Promotion caption draft pilot · No social-media publication or automatic price selection.</p><Link href="/studios/">Back to Creative Studios</Link></section>
  <section className="panel install-panel">
   <h2>1. Select active promotion</h2>
   <label>Branch code <input value={branch} disabled={busy||!!account.branchCode} onChange={e=>{setBranch(e.target.value);setOffers([]);setSelected("");setPrice("");resetDraft();}}/></label>
   <label>Exact product barcode <input value={barcode} disabled={busy} onChange={e=>{setBarcode(e.target.value);setOffers([]);setSelected("");setPrice("");resetDraft();}}/></label>
   <button className="admin-button" disabled={busy||!barcode.trim()||!branch.trim()} onClick={()=>void lookup()}>{busy?"Checking registry…":"Find active offers"}</button>
   {message&&<p role="status">{message}</p>}
   {offers.map(o=><label key={o.offer_id}><input type="radio" name="offer" checked={selected===o.offer_id} disabled={o.price_conflict} onChange={()=>{setSelected(o.offer_id);setPrice("");resetDraft();}}/>
    <strong>{o.description}</strong> · {o.campaign||"Promotion"} · {date(o.valid_from)} to {date(o.valid_to)}
    <small> · {o.source_file}, page {o.source_page}{o.price_conflict?" · Conflicting offer; needs review":""}</small></label>)}
  </section>
  {offer&&<section className="panel install-panel">
   <h2>2. Prepare draft</h2>
   <p>Central Tag This reference: {offer.tag_price===null?"Not available":priceFormatter.format(offer.tag_price)}. This reference is not automatically an approved public price.</p>
   <label>Authorized advertising price <input inputMode="decimal" value={price} onChange={e=>{setPrice(e.target.value);resetDraft();}}/></label>
   <label>Branch name <input value={location} onChange={e=>{setLocation(e.target.value);resetDraft();}}/></label>
   <label>Public contact details (optional) <input value={contact} onChange={e=>{setContact(e.target.value);resetDraft();}}/></label>
   <p><label><input type="checkbox" checked={approved} disabled={!validPrice} onChange={e=>{setApproved(e.target.checked);setCaption("");}}/> I independently confirmed the public advertising price, period, availability and terms.</label></p>
   <button className="admin-button" disabled={!approved||!validPrice||offer.price_conflict} onClick={generate}>Generate caption draft</button>
  </section>}
  {caption&&<section className="panel install-panel"><h2>3. Review caption</h2><textarea rows={12} value={caption} onChange={e=>setCaption(e.target.value)}/><p>Draft only. Review all text before any external publication.</p>
   <button className="admin-button" onClick={()=>void navigator.clipboard.writeText(caption).then(()=>setMessage("Draft copied.")).catch(()=>setMessage("Copy unavailable; select the draft text manually."))}>Copy draft</button>
  </section>}
 </main>;
}
