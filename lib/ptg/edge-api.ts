"use client";

import { createClient } from "@/lib/supabase/client";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import {healthSignal,healthResponse} from "@/lib/ptg/health-observation";

export const usesEdgeData = process.env.NEXT_PUBLIC_PTG_USE_EDGE_DATA === "true";

export async function invokePtgData(functionName: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publicKey) throw new Error("Supabase public environment variables are not configured.");

  const client = createClient();
  const { data: authData } = await client.auth.getSession();
  const sessionId = getPtgAppSessionId();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: publicKey,
  };
  if (authData.session?.access_token) headers.Authorization = "Bearer " + authData.session.access_token;
  if (sessionId) headers["x-ptg-session-id"] = sessionId;

  const response = await fetch(url.replace(/\/$/, "") + "/functions/v1/" + encodeURIComponent(functionName), {
    method: "POST",
    signal,
    headers,
    body: JSON.stringify(body),
  }).catch(error=>{if(!signal?.aborted)healthSignal("data","unavailable");throw error;});
  const result = await response.json().catch(() => ({})) as { ok?: boolean; message?: string };
  healthResponse("data",response,result.ok===true);
  if (!response.ok || result.ok !== true) {
    const error = new Error(result.message ?? "PTG data request failed.") as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  // A saved (or already present) memo/master import can complete missing
  // cross-app classifications. Failure here must not misreport the original
  // committed memo as failed; the separate synchronization receipt is visible.
  const syncEligible=(functionName==="ptg-memos"&&body.action==="import"&&String(body.importKind??"").toUpperCase()!=="SUBDEALER_PDF"&&!/^SUB/i.test(String(body.memoId??"")))||
    (functionName==="ptg-products"&&["master-import","master-import-reviewed"].includes(String(body.action)));
  if(syncEligible && result && "summary" in result && typeof window!=="undefined"){
    try{
      const {reconcileCatalog,importCodes}=await import("./catalog-auto-sync-client");
      const codes=importCodes(body);
      if(codes.length)Object.assign(result,{catalogSync:await reconcileCatalog(codes)});
    }catch(e){
      const catalogSync={sales:0,ptg:0,srps:0,review:0,scanned:0,errors:[e instanceof Error?e.message:"Catalog synchronization unavailable."]};
      Object.assign(result,{catalogSync});
      window.dispatchEvent(new CustomEvent("branchline:catalog-sync-result",{detail:catalogSync}));
    }
  }
  return result as Record<string, unknown>;
}
