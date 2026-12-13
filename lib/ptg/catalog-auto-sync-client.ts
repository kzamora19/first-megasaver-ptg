"use client";
import { createClient as createSalesClient } from "@supabase/supabase-js";
import { createClient as createPtgClient } from "@/lib/supabase/client";
import { getPtgAppSessionId, invokePtgAuth } from "@/lib/ptg/auth-client";
import { codeKey } from "./catalog-auto-sync.mjs";

export type Result = {sales:number;ptg:number;srps:number;review:number;errors:string[];scanned:number};
export const catalogSyncEvent = "branchline:catalog-sync-result";
let running: Promise<Result>|undefined;
const pending = new Set<string>();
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
async function work(codes?:string[]):Promise<Result>{
  const session=await verifyPtg(),ptg=createPtgClient(),sales=await salesAccess();
  const {reconcileWithClients}=await import("@/public/catalog-sync-core.mjs");
  return reconcileWithClients({ptg,sales,codes,checkSession:async()=>{
    if(session!==getPtgAppSessionId())throw new Error("PTG administrator session changed.");
  }});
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
