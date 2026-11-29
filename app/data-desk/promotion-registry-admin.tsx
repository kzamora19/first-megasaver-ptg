"use client";
import {useRef,useState} from "react";
import {invokePtgData} from "@/lib/ptg/edge-api";
import {getPtgAppSessionId} from "@/lib/ptg/auth-client";

type Branch={branch_code:string;branch_name:string};
type Override={mode:string;tag_price:number|null;cash_price:number|null;reason:string};
type Offer={offer_id:string;memo_number:string;source_file:string;campaign:string;barcode:string;description:string;source_page:number;valid_from:string;valid_to:string;tag_price:number|null;cash_price:number|null;revoked_at:string|null;base_applicable:boolean;branch_override:Override|null;marketing_approval?:{id:string;advertised_price:number;approved_at:string;evidence:string;current:boolean}|null};
type Legacy={id:string;memo_id:string;source_file:string;period:string;actual_rows:number;registry_rows:number;campaign:string|null;registry_campaign:string|null;status:string;verified_count?:number;printed_count?:number;source_exceptions?:number;exception_details?:{source_page:number;barcode:string;description:string;remarks:string;months:number;amount:number;printed_repeats:number;reason:string}[]};
type Mode="include"|"exclude"|"price"|"inherit";
const money=(n:number|null|undefined)=>n==null?"—":new Intl.NumberFormat("en-PH",{style:"currency",currency:"PHP"}).format(n);
const date=(s:string)=>{const d=new Date(s+"T00:00:00Z");return Number.isFinite(d.getTime())?d.toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric",timeZone:"UTC"}):s||"—";};
const price=(s:string)=>!s.trim()?null:Number(s);
function validPrice(s:string,positive:boolean){return !s.trim()||(/^\d{1,10}(?:\.\d{1,2})?$/.test(s.trim())&&Number(s)<=9999999999.99&&(positive?Number(s)>0:Number(s)>=0));}
async function request(action:string,body:Record<string,unknown>={}){
 return invokePtgData("ptg-memos",{action,...body},AbortSignal.timeout(30000));
}
export default function PromotionRegistryAdmin({verifyPtg,disabled=false}:{verifyPtg:(id:string)=>Promise<void>;disabled?:boolean}){
 const [sessionId]=useState(getPtgAppSessionId);
 const [branches,setBranches]=useState<Branch[]>([]),[branch,setBranch]=useState(""),[barcode,setBarcode]=useState("");
 const [offers,setOffers]=useState<Offer[]>([]),[selected,setSelected]=useState(""),[mode,setMode]=useState<Mode>("inherit");
 const [tag,setTag]=useState(""),[cash,setCash]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false);
 const [legacy,setLegacy]=useState<Legacy[]>([]),[offset,setOffset]=useState(0),[more,setMore]=useState(false),[loaded,setLoaded]=useState(false);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(""),[uncertain,setUncertain]=useState(false);
 const lock=useRef(false);
 const [adPrice,setAdPrice]=useState(""),[adEvidence,setAdEvidence]=useState(""),[adConfirmed,setAdConfirmed]=useState(false);
 function reset(){setOffers([]);setSelected("");setReason("");setConfirmed(false);setUncertain(false);}
 async function task(fn:()=>Promise<void>){
  if(disabled||lock.current)return;
  lock.current=true;setBusy(true);setError("");setMessage("");
  try{await verifyPtg(sessionId);await fn();}
  catch(e){setError(e instanceof Error?e.message:"Registry review failed.");}
  finally{lock.current=false;setBusy(false);}
 }
 async function loadOffers(){
  const value=await request("registry-offers",{barcode:barcode.trim(),branchCode:branch});
  const review=value.review as {offers?:Offer[]}|undefined;
  if(!Array.isArray(review?.offers))throw Error("Invalid offer receipt.");
  const rows=review.offers;
  setOffers(rows.slice(0,100));setSelected("");setConfirmed(false);setReason("");setUncertain(false);
  setMessage(rows.length?(rows.length>100?"First 100 results only; review exact source before any change.":"Offers loaded, including future, expired and excluded offers."):"No central offer for this exact barcode.");
 }
 function choose(o:Offer){setAdPrice("");setAdEvidence("");setAdConfirmed(false);setSelected(o.offer_id);const current=o.branch_override;setMode((current?.mode as Mode)??"inherit");setTag(current?.tag_price==null?"":String(current.tag_price));setCash(current?.cash_price==null?"":String(current.cash_price));setReason("");setConfirmed(false);}
 const current=offers.find(o=>o.offer_id===selected);
 const valid=!!current&&!current.revoked_at&&!!reason.trim()&&reason.trim().length<=1000&&confirmed&&!uncertain&&
  (mode!=="price"||(current.base_applicable&&validPrice(tag,true)&&validPrice(cash,false)&&(tag.trim()!==""||cash.trim()!=="")));
 async function save(){
  if(!valid||!current)return;
  await task(async()=>{
   try{
    await request("registry-override",{offerId:current.offer_id,branchCode:branch,mode,tagPrice:mode==="price"?price(tag):null,cashPrice:mode==="price"?price(cash):null,reason:reason.trim()});
    await loadOffers();setMessage("Branch exception saved and verified.");
   }catch(e){setUncertain(true);setConfirmed(false);throw e;}
  });
 }
 async function marketing(decision:"approve"|"revoke"){
  if(!current||current.revoked_at||uncertain||!adConfirmed||!adEvidence.trim()||(decision==="approve"&&(!adPrice.trim()||!validPrice(adPrice,true))))return;
  await task(async()=>{
   try {
    const result=await request("registry-ad-approval",{offerId:current.offer_id,branchCode:branch,decision,price:decision==="approve"?Number(adPrice):null,evidence:adEvidence.trim()});
    if(result.ok!==true)throw Error("Advertising approval receipt unavailable.");
    await loadOffers();setAdConfirmed(false);setAdPrice("");setAdEvidence("");
    setMessage(decision==="approve"?"Advertising amount authorized. MegaPost checks current eligibility on export.":"Advertising authorization retired.");
   } catch(e){setUncertain(true);setAdConfirmed(false);throw e;}
  });
 }
 async function reconcile(next:number){
  await task(async()=>{
   const value=await request("registry-reconcile",{offset:next});
   const review=value.review as {rows?:Legacy[]}|undefined;
   if(!Array.isArray(review?.rows))throw Error("Invalid reconciliation receipt.");
   setLegacy(review.rows.slice(0,50));setMore(review.rows.length>50);setOffset(next);setLoaded(true);
  });
 }
 return <section className="admin-card">
  <h2>Central promotion administration</h2>
  <p>System Admin only. Base offers are immutable; branch exceptions are audited separately.</p>
  <details><summary>Branch exceptions and overrides</summary>
   <fieldset disabled={busy||disabled}>
    <button type="button" onClick={()=>void task(async()=>{const r=await request("registry-branches");if(!Array.isArray(r.branches))throw Error("Branch list unavailable.");setBranches(r.branches as Branch[]);})}>Load branches</button>
    <label>Branch <select value={branch} disabled={uncertain} onChange={e=>{setBranch(e.target.value);reset();}}><option value="">Choose branch</option>{branches.map(b=><option key={b.branch_code} value={b.branch_code}>{b.branch_name}</option>)}</select></label>
    <label>Exact barcode <input maxLength={80} value={barcode} disabled={uncertain} onChange={e=>{setBarcode(e.target.value);reset();}}/></label>
    <button type="button" disabled={!branch||!barcode.trim()} onClick={()=>void task(loadOffers)}>{uncertain?"Verify change / reload offers":"Find offers"}</button>
    {offers.map(o=><div key={o.offer_id}><label><input type="radio" name="admin-registry-offer" disabled={!!o.revoked_at||uncertain} checked={selected===o.offer_id} onChange={()=>choose(o)}/>
     {o.description} · {o.campaign||"Promotion"} · {money(o.tag_price)} · {date(o.valid_from)} to {date(o.valid_to)}</label>
     <p>{o.memo_number||"Unnumbered memo"} · {o.source_file}, page {o.source_page} · Base scope: {o.base_applicable?"Applicable":"Not applicable"} · {o.revoked_at?"Reverted":o.branch_override?.mode||"Inherit"}
     {o.branch_override&&<> · Override Tag {money(o.branch_override.tag_price)} · Cash {money(o.branch_override.cash_price)} · {o.branch_override.reason}</>}
     {o.marketing_approval&&<> · Advertising approval: {money(o.marketing_approval.advertised_price)} · {o.marketing_approval.current?"Current":"Stale — review required"}</>}</p></div>)}
    {current&&<div>
     <label>Exception <select disabled={uncertain} value={mode} onChange={e=>{setMode(e.target.value as Mode);setConfirmed(false);}}>
      <option value="inherit">Restore inherited scope / prices</option><option value="include">Include this branch</option><option value="exclude">Exclude this branch</option><option value="price" disabled={!current.base_applicable}>Override prices for applicable branch</option></select></label>
     {mode==="price"&&<><label>Tag This override (blank inherits) <input inputMode="decimal" value={tag} onChange={e=>{setTag(e.target.value);setConfirmed(false);}}/></label><label>Cash override (blank inherits) <input inputMode="decimal" value={cash} onChange={e=>{setCash(e.target.value);setConfirmed(false);}}/></label></>}
     <label>Documented reason <textarea maxLength={1000} value={reason} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
     <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I verified this source offer, branch and authorized exception.</label>
     <button className="admin-button" type="button" disabled={!valid} onClick={()=>void save()}>Save audited exception</button>
     {process.env.NEXT_PUBLIC_PTG_ENABLE_MEGAPOST_STUDIO==="true"&&<details><summary>Independent advertising-price authorization</summary>
       <p>Do not copy Tag This or cash prices automatically. Record the approved public amount and evidence from authorized marketing instructions.</p>
       <label>Advertising amount <input inputMode="decimal" value={adPrice} onChange={e=>{setAdPrice(e.target.value);setAdConfirmed(false);}}/></label>
       <label>Authorization reference or reason <textarea maxLength={1000} value={adEvidence} onChange={e=>{setAdEvidence(e.target.value);setAdConfirmed(false);}}/></label>
       <label><input type="checkbox" checked={adConfirmed} onChange={e=>setAdConfirmed(e.target.checked)}/> I independently verified the authorized public price and source, or the reason for retiring approval.</label>
       <button type="button" disabled={uncertain||!adConfirmed||!adEvidence.trim()||!adPrice.trim()||!validPrice(adPrice,true)} onClick={()=>void marketing("approve")}>Authorize public amount</button>
       <button type="button" disabled={uncertain||!adConfirmed||!adEvidence.trim()} onClick={()=>void marketing("revoke")}>Retire authorization</button>
     </details>}
    </div>}
   </fieldset>
   {uncertain&&<p role="alert">Verification required before another change. Reload the current branch and barcode to confirm the outcome.</p>}
  </details>
  <details><summary>Legacy memo reconciliation (read only)</summary>
   <p>Match existing PDF memo identities by file digest. Counts alone do not certify equivalent offers. Re-import original source PDFs for review; no legacy record is changed here.</p>
   <button type="button" disabled={busy||disabled} onClick={()=>void reconcile(0)}>Check existing PDF memos</button>
   {loaded&&<><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Source PDF / memo</th><th>Legacy offers</th><th>Registry offers</th><th>Review status</th></tr></thead>
   <tbody>{legacy.map(row=><tr key={row.id}><td>{row.source_file}<br/>{row.memo_id}<br/>{row.campaign??"Unnamed promotion"}</td><td>{row.actual_rows}</td><td>{row.registry_rows}</td><td>{row.status}{row.registry_campaign!==row.campaign&&row.registry_campaign&&<> · Campaign differs: {row.registry_campaign}</>}
      {typeof row.verified_count==="number"&&<p>{row.verified_count} verified offers · {row.printed_count??row.verified_count} printed rows</p>}
      {!!row.source_exceptions&&<details><summary>{row.source_exceptions} printed installment-only rows — review</summary>
       {(row.exception_details??[]).map(e=><p key={[e.source_page,e.barcode,e.description,e.amount].join("|")}>Page {e.source_page} · {e.barcode} · {e.description} · {e.months} months: {money(e.amount)}{e.printed_repeats>1?" · "+e.printed_repeats+" identical printed rows":""} · {e.reason}</p>)}
       {!row.exception_details?.length&&<p>Source exception details unavailable; review the original memo.</p>}</details>}</td></tr>)}</tbody></table></div>
   {!legacy.length&&<p>No PDF memos found on this page.</p>}
   <button type="button" disabled={busy||disabled||offset===0} onClick={()=>void reconcile(Math.max(0,offset-50))}>Previous</button>
   <button type="button" disabled={busy||disabled||!more} onClick={()=>void reconcile(offset+50)}>Next</button></>}
  </details>
  {busy&&<p role="status">Checking registry…</p>}{message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
