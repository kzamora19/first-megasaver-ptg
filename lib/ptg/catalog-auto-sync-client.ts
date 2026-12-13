"use client";
import { createClient as createSalesClient, type SupabaseClient } from "@supabase/supabase-js";
import { createClient as createPtgClient } from "@/lib/supabase/client";
import { getPtgAppSessionId, invokePtgAuth } from "@/lib/ptg/auth-client";
import { codeKey, missing, planCatalogSync } from "./catalog-auto-sync.mjs";
import { missingSrp, planReferenceSrps } from "./promotion-standard-srp.mjs";

type Row = {id:string;barcode:string;brand:string|null;category:string|null;sub_category:string|null;description?:string;model_description?:string;branch_id?:string;srp?:number|string|null};
type Memo = {barcode:string;brand:string|null;category:string|null;model:string|null;price_memos:{branch_id:string|null;memo_id:string}|{branch_id:string|null;memo_id:string}[]|null};
type Repair = {id:string;barcode:string;branch_id?:string;description:string;before:Record<string,string|null>;changes:Record<string,string>};
export type Result = {sales:number;ptg:number;srps:number;review:number;errors:string[];scanned:number};
export const catalogSyncEvent = "branchline:catalog-sync-result";
let running: Promise<Result>|undefined;
const pending = new Set<string>();
const slice = <T,>(rows:T[], size:number) => Array.from({length:Math.ceil(rows.length/size)},(_,i)=>rows.slice(i*size,(i+1)*size));
const variants = (codes:string[]) => [...new Set(codes.flatMap(c=>[c,c.replace(/^0+(?=\d)/,"")]))];
const plain = (v:unknown) => String(v??"").trim().toUpperCase();
async function page<T>(request:(first:number)=>PromiseLike<{data:T[]|null;error:unknown}>):Promise<T[]>{
  const rows:T[]=[];
  for(let first=0;first<100000;first+=500){
    const {data,error}=await request(first);
    if(error||!data)throw new Error("Could not read complete catalog evidence.");
    rows.push(...data);
    if(data.length<500)return rows;
  }
  throw new Error("Catalog evidence limit reached; no incomplete plan was applied.");
}
async function salesAccess(){
  const url=process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL,key=process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_PUBLISHABLE_KEY;
  if(!url||!key)throw new Error("Sales Tracker is not configured.");
  const c=createSalesClient(url,key,{auth:{detectSessionInUrl:false,autoRefreshToken:false,storage:{
    getItem:name=>sessionStorage.getItem(name)??localStorage.getItem(name),
    setItem:()=>{},removeItem:()=>{}
  }}});
  const {data:stored}=await c.auth.getSession(),token=stored.session?.access_token;
  if(!token)throw new Error("Sign in to Sales Tracker as administrator to complete synchronization.");
  const {data:user,error}=await c.auth.getUser(token);
  if(error||!user.user)throw new Error("Sales Tracker administrator session expired.");
  const client=createSalesClient(url,key,{accessToken:async()=>token});
  const profile=await client.from("profiles").select("role,active,dealer_id").eq("id",user.user.id).maybeSingle();
  if(profile.error||!profile.data?.active||profile.data.role!=="admin"||!profile.data.dealer_id)throw new Error("Sales Tracker administrator access required.");
  const branches=await client.from("branches").select("id").eq("dealer_id",profile.data.dealer_id).order("id");
  if(branches.error||!branches.data?.length)throw new Error("Could not verify branch scope.");
  return {client,userId:user.user.id,dealerId:String(profile.data.dealer_id),branchIds:branches.data.map(r=>String(r.id))};
}
async function verifyPtg(){
  const id=getPtgAppSessionId();
  if(!id)throw new Error("PTG administrator session required.");
  const {account}=await invokePtgAuth("session");
  if(!account||account.role!=="SYSTEM_ADMIN"||account.mustChangePassword||id!==getPtgAppSessionId())throw new Error("PTG System Admin access required.");
  return id;
}
async function patch(client:SupabaseClient,table:"products"|"product_master",row:Repair){
  const description=table==="products"?"model_description":"description";
  let q=client.from(table).update({...row.changes,updated_at:new Date().toISOString()}).eq("id",row.id).eq("barcode",row.barcode).eq(description,row.description);
  if(table==="products")q=q.eq("branch_id",row.branch_id).eq("active",true);
  for(const field of ["brand","category","sub_category"]){
    const before=row.before[field];
    q=before==null?q.is(field,null):q.eq(field,before);
  }
  const {data,error}=await q.select("id,brand,category,sub_category");
  if(error||data?.length!==1)throw new Error("Catalog changed or write permission denied: "+row.barcode);
  if(Object.entries(row.changes).some(([k,v])=>plain(data[0][k as keyof typeof data[0]])!==plain(v)))throw new Error("Classification verification failed: "+row.barcode);
}
async function work(codes?:string[]):Promise<Result>{
  const result:Result={sales:0,ptg:0,srps:0,review:0,errors:[],scanned:0};
  try {
  const session=await verifyPtg(),ptg=createPtgClient(),sales=await salesAccess();
  // One stable scan for the established taxonomy and missing products. No
  // fallback to a different dealer or branch, and no stock/price access.
  const columns="id,branch_id,barcode,brand,category,sub_category,model_description,srp";
  const products:Row[]=[];
  if(codes){
    for(const batch of slice([...new Set(codes.map(codeKey).filter(Boolean))],100))
      products.push(...await page<Row>(first=>sales.client.from("products").select(columns).in("branch_id",sales.branchIds).in("barcode",variants(batch)).eq("active",true).order("id").range(first,first+499)));
  }else products.push(...await page<Row>(first=>sales.client.from("products").select(columns).in("branch_id",sales.branchIds).eq("active",true).order("id").range(first,first+499)));
  const taxonomy=codes?await page<{id:string;barcode:string;category:string|null;sub_category:string|null}>(first=>sales.client.from("products").select("id,barcode,category,sub_category").eq("branch_id",sales.branchIds[0]).eq("active",true).not("category","is",null).order("id").range(first,first+499)):products;
  let wanted=codes?new Set(codes.map(codeKey).filter(Boolean)):new Set(products.filter(r=>missing(r.brand)||missing(r.category)||missing(r.sub_category)||missingSrp(r.srp)).map(r=>codeKey(r.barcode)).filter(Boolean));
  if(!codes){
    const masterMissing=await page<Row>(first=>ptg.from("product_master").select("id,barcode,description,brand,category,sub_category").order("id").range(first,first+499));
    for(const r of masterMissing)if(missing(r.brand)||missing(r.category)||missing(r.sub_category))wanted.add(codeKey(r.barcode));
  }
  wanted.delete("");result.scanned=wanted.size;
  // Subdealer offers are never evidence for shared product metadata.
  // The subdealer importer enforces SUB-series identifiers; exclude all of them.
  const byCode=new Map<string,Row[]>();
  for(const r of products){const k=codeKey(r.barcode);byCode.set(k,[...(byCode.get(k)??[]),r]);}
  for(const batch of slice([...wanted],100)){
    if(session!==getPtgAppSessionId())throw new Error("PTG administrator session changed.");
    const v=variants(batch);
    const [masters,rawMemos]=await Promise.all([
      page<Row>(first=>ptg.from("product_master").select("id,barcode,description,brand,category,sub_category").in("barcode",v).order("id").range(first,first+499)),
      page<Memo>(first=>ptg.from("memo_products").select("barcode,brand,category,model,price_memos!inner(branch_id,memo_id)").in("barcode",v).is("price_memos.branch_id",null).order("id").range(first,first+499))
    ]);
    const memos=rawMemos.filter(r=>{const parent=Array.isArray(r.price_memos)?r.price_memos[0]:r.price_memos;return parent&&parent.branch_id===null&&!/^SUB/i.test(parent.memo_id);});
    const local= batch.flatMap(c=>byCode.get(c)??[]);
    const plan=planCatalogSync({products:local,masters,memos,taxonomy,selectedCodes:batch});
    result.review+=plan.issues.length;
    // CAS writes only missing classifications; existing values, SRPs, stock,
    // serials and descriptions are never included in the update payload.
    for(const row of plan.sales as Repair[]){
      try{await patch(sales.client,"products",row);result.sales++;}catch(e){result.errors.push(e instanceof Error?e.message:"Sales catalog write failed.");}
    }
    for(const row of plan.ptg as Repair[]){
      try{await patch(ptg,"product_master",row);result.ptg++;}catch(e){result.errors.push(e instanceof Error?e.message:"PTG catalog write failed.");}
    }
    if(local.some(row=>missingSrp(row.srp))){
      const references=await page<{barcode:string;model_description:string;srp:number|string|null}>(first=>ptg.from("product_srp").select("barcode,model_description,srp").in("barcode",v).order("id").range(first,first+499));
      for(const repair of planReferenceSrps(local,references,batch)){
        const matches=local.filter(row=>row.branch_id===repair.branch_id&&row.barcode===repair.barcode);
        if(matches.length!==1)continue;
        const row=matches[0];
        const q=sales.client.from("products").update({srp:repair.srp,updated_at:new Date().toISOString()})
          .eq("id",row.id).eq("branch_id",repair.branch_id).eq("barcode",repair.barcode).eq("model_description",repair.model_description).eq("active",true);
        const {data,error}=await (row.srp===null?q.is("srp",null):q.eq("srp",0)).select("srp");
        if(error||data?.length!==1||Number(data[0].srp)!==repair.srp)result.errors.push("Standard SRP synchronization not confirmed: "+repair.barcode);
        else result.srps++;
      }
    }
  }
  }catch(e){result.errors.push(e instanceof Error?e.message:"Catalog synchronization unavailable.");}
  return result;
}
export async function reconcileCatalog(codes?:string[]):Promise<Result>{
  if(codes)for(const code of codes){const k=codeKey(code);if(k)pending.add(k);}
  if(running){
    await running;
    if(codes&&pending.size)return reconcileCatalog([...pending]);
    if(!codes)return reconcileCatalog();
    return {sales:0,ptg:0,srps:0,review:0,errors:[],scanned:0};
  }
  const selected=codes?[...pending]:undefined;pending.clear();
  running=work(selected).catch(e=>({sales:0,ptg:0,srps:0,review:0,scanned:0,errors:[e instanceof Error?e.message:"Catalog synchronization unavailable."]}));
  try{
    const result=await running;
    if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent(catalogSyncEvent,{detail:result}));
    return result;
  }finally{running=undefined;}
}
export function importCodes(body:Record<string,unknown>):string[]{
  const rows=Array.isArray(body.products)?body.products:Array.isArray(body.rows)?body.rows:[];
  return [...new Set(rows.map(r=>codeKey(r&&typeof r==="object"?(r as Record<string,unknown>).barcode:"")).filter(Boolean))];
}
