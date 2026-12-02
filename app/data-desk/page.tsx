"use client";
import CampaignReferenceReview from "@/components/campaign-reference-review";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import ClientSessionGate from "@/components/client-session-gate";
import { getPtgAppSessionId, invokePtgAuth } from "@/lib/ptg/auth-client";
import { invokePtgData } from "@/lib/ptg/edge-api";
import BatchImport from "./batch-import";
import PromotionPdfConverter from "./promotion-pdf-converter";
import PromotionRegistryConverter from "./promotion-registry-converter";
import SubdealerMemoImporter from "@/app/price-memos/subdealer/subdealer-memo-importer";
import UnifiedInvitations from "./unified-invitations";
import WorkspaceInvitations from "./workspace-invitations";
import SecurityWorkspace from "@/app/admin/accounts/security-workspace";
import { deskSalesTools } from "@/lib/ptg/batch-import";
import { recoverSalesCatalog } from "@/lib/ptg/catalog-recovery.mjs";
import { reconcileCatalogRows,type CatalogComparison } from "@/lib/ptg/catalog-reconciliation.mjs";
import { combineCatalogs, destinations, publishCatalog, readCatalog, pilotLimit, workbookLimit, reviewRowLimit, type CatalogRow, type Destination, type ImportResults } from "@/lib/ptg/catalog-pilot";

const writes = process.env.NEXT_PUBLIC_PTG_ENABLE_CATALOG_PILOT_WRITES === "true";
const names = { sales: "Sales Tracker", ptg: "PTG" };
const megabyte = 1024 * 1024;
const previewLimit = 100;
let tracker: SupabaseClient | undefined;

function trackerClient() {
  const url = process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Sales Tracker is not configured for this pilot.");
  return tracker ??= createClient(url, key, {
    auth: {
      detectSessionInUrl: false,
      autoRefreshToken: false,
      storage: {
        getItem: name => sessionStorage.getItem(name) ?? localStorage.getItem(name),
        setItem: (name, value) => {
          const remember = sessionStorage.getItem(name) === null &&
            (localStorage.getItem(name) !== null || localStorage.getItem("branchline-remember") !== "0");
          (remember ? localStorage : sessionStorage).setItem(name, value);
          (remember ? sessionStorage : localStorage).removeItem(name);
        },
        removeItem: name => { sessionStorage.removeItem(name); localStorage.removeItem(name); },
      },
    },
  });
}

async function verifyPtg(sessionId: string) {
  if (!sessionId || getPtgAppSessionId() !== sessionId) throw new Error("Sign in to PTG as System Admin and review the file again.");
  const { account } = await invokePtgAuth("session");
  if (!account || account.role !== "SYSTEM_ADMIN" || account.mustChangePassword || getPtgAppSessionId() !== sessionId) {
    throw new Error("An active PTG System Admin session is required.");
  }
}

async function verifySales() {
  const sessionClient = trackerClient();
  const { data: stored } = await sessionClient.auth.getSession();
  const token = stored.session?.access_token;
  if (!token) throw new Error("Sign in to Sales Tracker as an administrator in this browser session.");
  const { data, error } = await sessionClient.auth.getUser(token);
  if (error || !data.user) throw new Error("Sign in to Sales Tracker as an administrator in this browser session.");
  const client = createClient(process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_PUBLISHABLE_KEY!, { accessToken: async () => token });
  const { data: profile, error: profileError } = await client.from("profiles").select("role,active,dealer_id").eq("id", data.user.id).maybeSingle();
  if (profileError || !profile?.active || profile.role !== "admin" || !profile.dealer_id) {
    throw new Error("An active Sales Tracker administrator account is required.");
  }
  const { data: capabilities, error: capabilityError } = await client.rpc("unified_import_capabilities");
  if (capabilityError || capabilities?.version !== 1) throw new Error("Sales Tracker's catalog import is unavailable.");
  const { data: branches, error: branchError } = await client.from("branches").select("id,name,code").eq("dealer_id", profile.dealer_id).order("id");
  if (branchError || !branches?.length) throw new Error("Could not verify the Sales Tracker branch scope.");
  return { scope: { userId: data.user.id, branches: branches as { id: string; name: string; code: string }[] }, client };
}

type Review = { sourceNames: string[]; rows: CatalogRow[]; sales?: Awaited<ReturnType<typeof verifySales>>["scope"] };

type PendingImport = { id: string; created_at: string; committed: number; total_steps: number };

function SalesImportReconciliation({ sessionId }: { sessionId: string }) {
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<PendingImport[]>();
  const [error, setError] = useState("");

  async function load() {
    setBusy(true);
    setError("");
    setRows(undefined);
    try {
      await verifyPtg(sessionId);
      const { scope, client } = await verifySales();
      const date = new Date().toISOString().slice(0, 10);
      const { data, error: failure } = await client.rpc("branchline_quality_source_checks", {
        p_branches: scope.branches.map(branch => branch.id),
        p_from: date,
        p_to: date,
      });
      await verifyPtg(sessionId);
      const current = await verifySales();
      if (JSON.stringify(current.scope) !== JSON.stringify(scope)) {
        throw new Error("The Sales Tracker account or branch scope changed. Check again.");
      }
      if (failure || !Array.isArray(data?.pending_imports)) {
        throw new Error("Pending plans could not be verified for this Sales Tracker account.");
      }
      setRows(data.pending_imports.map(({ id, created_at, committed, total_steps }: PendingImport) =>
        ({ id, created_at, committed, total_steps })));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not verify pending plans.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-card" aria-label="Sales Tracker import reconciliation">
    <h2>Sales Tracker import reconciliation</h2>
    <button className="admin-button" type="button" disabled={busy} onClick={() => void load()}>
      {busy ? "Checking…" : "Check pending import plans"}
    </button>
    {error && <p role="alert">{error}</p>}
    {rows && (rows.length ? <>
      <p>Up to 200 recent incomplete plans across the authorized dealer. To resume, reopen the same source file in Sales Tracker Import Center.</p>
      <div className="admin-table-wrap"><table className="admin-table">
        <thead><tr><th>Plan ID</th><th>Created</th><th>Confirmed steps</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td>{row.id}</td>
          <td>{new Date(row.created_at).toLocaleString("en-PH")}</td><td>{row.committed} / {row.total_steps}</td></tr>)}</tbody>
      </table></div>
    </> : <p role="status">No pending import plans.</p>)}
  </section>;
}

function CatalogPilot() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Destination[]>([]);
  const [review, setReview] = useState<Review>();
  const [results, setResults] = useState<ImportResults>({});
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [ptgEvidence,setPtgEvidence]=useState<CatalogComparison[]>();
  const [salesEvidence,setSalesEvidence]=useState<{branch:string;rows:CatalogComparison[]}[]>();
  const [error, setError] = useState("");
  const running = useRef(false);
  const [sessionId] = useState(getPtgAppSessionId);

  useEffect(() => {
    let active = true;
    async function check() {
      try {
        if (!sessionId || getPtgAppSessionId() !== sessionId) throw new Error();
        await invokePtgAuth("session-status");
      } catch {
        if (active) router.replace("/dashboard/");
      }
    }
    const timer = window.setInterval(() => void check(), 30_000);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [router, sessionId]);

  function clearReview() {
    setPtgEvidence(undefined);
    setSalesEvidence(undefined);
    setReview(undefined);
    setResults({});
    setConfirmed(false);
    setError("");
  }

  async function reviewCatalog() {
    if (!files.length || !selected.length || running.current) return;
    running.current = true;
    setBusy(true);
    clearReview();
    try {
      if (files.length > workbookLimit || files.reduce((total, file) => total + file.size, 0) > 160 * megabyte) {
        throw new Error("Choose up to " + workbookLimit + " workbooks totaling 160 MB or less.");
      }
      await verifyPtg(sessionId);
      const xlsx = await import("xlsx");
      const batches = [];
      for (const [index, file] of files.entries()) {
        try {
          setProgress("Reading workbook " + (index + 1) + " of " + files.length + "…");
          if (!/\.xlsx$/i.test(file.name) || file.name.length > 240 || file.size > 20 * megabyte) {
            throw new Error("Choose an .xlsx file up to 20 MB with a name of 240 characters or fewer.");
          }
          const rows = readCatalog(xlsx.read(await file.arrayBuffer(), { type: "array" }), xlsx);
          batches.push({ name: file.name, rows });
        } catch (reason) {
          throw new Error(file.name + ": " + (reason instanceof Error ? reason.message : "Unable to read workbook."));
        }
      }
      const rows = combineCatalogs(batches);
      const sales = selected.includes("sales") ? (await verifySales()).scope : undefined;
      setReview({ sourceNames: files.map(file => file.name), rows, sales });
      setResults(Object.fromEntries(selected.map(destination => [destination, { state: "pending" }])));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The import review could not be completed.");
    } finally {
      running.current = false;
      setProgress("");
      setBusy(false);
    }
  }

  async function checkPtgDestination(){
    if(!review||!selected.includes("ptg")||review.rows.length>pilotLimit||running.current)return;
    running.current=true;setBusy(true);setPtgEvidence(undefined);setError("");
    try{await verifyPtg(sessionId);const rows:object[]=[];for(const item of review.rows){await verifyPtg(sessionId);const data=await invokePtgData("ptg-products",{action:"master-search",q:item.barcode,field:"barcode",exact:true});if(!Array.isArray(data.products))throw Error("Product Master comparison unavailable.");rows.push(...data.products);}
      await verifyPtg(sessionId);setPtgEvidence(reconcileCatalogRows(review.rows,rows));
    }catch(e){setError(e instanceof Error?e.message:"Destination comparison unavailable.");}finally{running.current=false;setBusy(false);}
  }
  async function checkSalesDestination(){
    if(!review||!review.sales||!selected.includes("sales")||review.rows.length>pilotLimit||running.current)return;
    running.current=true;setBusy(true);setSalesEvidence(undefined);setError("");
    const expectedScope=review.sales;
    const authorized=async()=>{await verifyPtg(sessionId);const value=await verifySales();if(JSON.stringify(value.scope)!==JSON.stringify(expectedScope))throw Error("Sales Tracker scope changed. Review again.");return value.client;};
    try{
      const current=await authorized();
      const expected=review.rows.map(row=>({...row,barcode:/^\d{1,7}$/.test(row.barcode)?row.barcode.padStart(8,"0"):row.barcode}));
      const evidence=[];
      for(const branch of expectedScope.branches){
        const {data,error}=await current.from("products").select("barcode,model_description,brand,category,sub_category").eq("branch_id",branch.id).eq("active",true).in("barcode",expected.map(row=>row.barcode));
        if(error||!Array.isArray(data))throw Error("Authorized Sales Tracker catalog check unavailable.");
        evidence.push({branch:branch.name,rows:reconcileCatalogRows(expected,data.map(row=>({...row,description:row.model_description})))});
      }
      await authorized();setSalesEvidence(evidence);
    }catch(e){setError(e instanceof Error?e.message:"Sales Tracker catalog check unavailable.");}finally{running.current=false;setBusy(false);}
  }
  async function save() {
    if (!writes || !review || review.rows.length > pilotLimit || !confirmed || running.current) return;
    running.current = true;
    setBusy(true);
    let approvedSalesClient: SupabaseClient | undefined;
    try {
      await publishCatalog(results, async destination => {
        await verifyPtg(sessionId);
        if (destination !== "sales") return;
        const current = await verifySales();
        if (JSON.stringify(current.scope) !== JSON.stringify(review.sales)) {
          throw new Error("The Sales Tracker account or branch scope changed. Start a new review.");
        }
        approvedSalesClient = current.client;
      }, async destination => {
        if (destination === "ptg") {
          try {
            const result=await invokePtgData("ptg-products", { action: "master-import-reviewed",
              sourceFile: review.sourceNames.length === 1 ? review.sourceNames[0] : "Data Desk · " + review.sourceNames.length + " reviewed workbooks",
              rows: review.rows });
            const receipt=result.receipt as {receiptId?:string;products?:number;recovered?:boolean}|undefined;
            if(!receipt||typeof receipt.receiptId!=="string"||receipt.products!==review.rows.length)throw Error("PTG receipt could not be confirmed.");
            return {state:"saved",detail:(receipt.recovered?"Recovered":"Committed")+" PTG receipt "+receipt.receiptId};
          } catch (reason) {
            if (reason instanceof Error && "status" in reason && [400, 401, 403, 429].includes(Number(reason.status))) {
              return { state: "blocked", detail: reason.message };
            }
            throw reason;
          }
        } else {
          if (!approvedSalesClient) return { state: "blocked", detail: "Sales Tracker authorization is missing." };
          const salesClient=approvedSalesClient;
          await recoverSalesCatalog(review.rows,(name,params)=>salesClient.rpc(name,params),async()=>{
            await verifyPtg(sessionId);
            const current=await verifySales();
            if(JSON.stringify(current.scope)!==JSON.stringify(review.sales))throw Error("Sales Tracker scope changed; reopen the same reviewed catalog to reconcile.");
          });
        }
        return { state: "saved" };
      }, setResults);
    } finally {
      running.current = false;
      setBusy(false);
      setConfirmed(false);
    }
  }

  const canSave = Object.values(results).some(result => result.state === "pending" || result.state === "blocked");
  const started = Object.values(results).some(result => result.state !== "pending");
  const uncertain = Object.values(results).some(result => result.state === "verify");
  return <main className="ptg-main">
    <h1>Cross-App Catalog Review</h1>
    <SalesImportReconciliation sessionId={sessionId} />
    <p>Sales Tracker catalog submissions use durable receipts. If a response is lost, review the same rows again to reconcile the previous result; do not blindly resend to PTG.</p>
    <p>Check product details and barcodes before sending a catalog to Sales Tracker, PTG, or both. This review reads the Products sheet and checks for missing fields and duplicate barcodes across workbooks.</p>
    {!writes && <p role="status"><strong>Dry run only.</strong> Live saving is disabled in this build.</p>}
    <section className="admin-card">
      <fieldset disabled={busy || uncertain}>
        <legend>Workbooks and destinations</legend>
        <label className="upload-drop"><input type="file" multiple accept=".xlsx" onChange={event => {
          setFiles(Array.from(event.target.files ?? [])); clearReview();
        }} /><strong>Choose Products workbooks</strong><span>Up to {workbookLimit} Excel workbooks · 20 MB each · 160 MB combined</span></label>
        <p className="admin-muted">Up to {reviewRowLimit.toLocaleString("en-US")} product rows per review.</p>
        {files.length > 0 && <details><summary>{files.length} workbooks selected</summary>
          <ul>{files.map((file, index) => <li key={index}>{file.name}</li>)}</ul></details>}
        {destinations.map(destination => <p key={destination}><label><input type="checkbox" checked={selected.includes(destination)}
          onChange={event => {
            setSelected(event.target.checked ? [...selected, destination] : selected.filter(value => value !== destination));
            clearReview();
          }} /> {names[destination]}</label></p>)}
        <button className="admin-button" type="button" onClick={() => void reviewCatalog()}
          disabled={!files.length || !selected.length || started}>{busy && !review ? "Checking…" : "Review catalog"}</button>
      </fieldset>
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
    {review && <section className="admin-card">
      <h2>Review {review.rows.length} products</h2>
      <p>Source workbooks: {review.sourceNames.length}</p>
      <ul aria-live="polite">{destinations.filter(destination => results[destination]).map(destination => {
        const result = results[destination]!;
        return <li key={destination}><strong>{names[destination]}</strong> · {destination === "sales"
          ? review.sales?.branches.map(branch => branch.name).join(", ") + " (" + review.rows.length * (review.sales?.branches.length ?? 0) + " catalog rows)"
          : review.rows.length + " global Product Master rows"} · {result.state === "pending" ? "Ready" :
          result.state === "saved" ? "Saved"+(result.detail?" · "+result.detail:"") : result.state === "blocked" ? "Blocked. " + result.detail :
          "Result uncertain. Check the destination before starting another import."}</li>;
      })}</ul>
      <div className="admin-table-wrap"><table className="admin-table">
        <thead><tr><th>Barcode</th><th>Description</th><th>Brand</th><th>Category</th><th>Subcategory</th></tr></thead>
        <tbody>{review.rows.slice(0, previewLimit).map(row => <tr key={row.barcode}>
          <td>{row.barcode}</td><td>{row.description}</td><td>{row.brand}</td><td>{row.category}</td><td>{row.sub_category}</td>
        </tr>)}</tbody>
      </table></div>
      {selected.includes("sales")&&review.rows.length<=pilotLimit&&<><button type="button" className="admin-button" disabled={busy} onClick={()=>void checkSalesDestination()}>Check current Sales Tracker records (read only)</button>{salesEvidence&&<><p>Matching data is not proof of a specific transaction. Durable receipts remain authoritative.</p>{salesEvidence.map(group=><details key={group.branch}><summary>{group.branch} · {group.rows.filter(row=>row.state==="matches").length} of {group.rows.length} match</summary><table className="admin-table"><thead><tr><th>Barcode</th><th>Current evidence</th><th>Different fields</th></tr></thead><tbody>{group.rows.map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.state}</td><td>{r.fields.join(", ")||"—"}</td></tr>)}</tbody></table></details>)}</>}</>}
      {selected.includes("ptg")&&review.rows.length<=pilotLimit&&<><button type="button" className="admin-button" disabled={busy} onClick={()=>void checkPtgDestination()}>Check current PTG records (read only)</button>{ptgEvidence&&<><p role="status">{ptgEvidence.filter(r=>r.state==="matches").length} of {ptgEvidence.length} exact current records match. This is not a transaction receipt; uncertain imports remain locked.</p><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Current evidence</th><th>Different fields</th></tr></thead><tbody>{ptgEvidence.map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.state}</td><td>{r.fields.join(", ")||"—"}</td></tr>)}</tbody></table></div></>}</>}
      {review.rows.length > previewLimit && <p className="admin-muted">Showing the first {previewLimit} products. All {review.rows.length.toLocaleString("en-US")} were checked.</p>}
      {writes && review.rows.length > pilotLimit && <p>Live pilot saving is limited to {pilotLimit} products at a time.</p>}
      {writes && review.rows.length <= pilotLimit && canSave && <p><label><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} /> I reviewed the records and destination scope.</label>{" "}
        <button className="admin-button" type="button" onClick={() => void save()} disabled={!confirmed || busy}>
          {busy ? "Saving…" : started ? "Retry blocked destinations" : "Save reviewed catalog"}
        </button></p>}
    </section>}
  </main>;
}

function DataDeskView() {
  const query = useSearchParams();
  const catalog = query.get("mode") === "catalog";
  const srp = query.get("mode") === "srp";
  const promotionPdf = query.get("mode") === "promotion-pdf";
  const centralPromotion = query.get("mode") === "promotion-registry";
  const centralAvailable = process.env.NEXT_PUBLIC_PTG_ENABLE_PROMOTION_REGISTRY === "true";
  const subdealerPdf = query.get("mode") === "subdealer";
  const unifiedInvites = query.get("mode") === "invitations";
  const invitationDrafts = query.get("mode") === "invitation-drafts";
  const tool = deskSalesTools.find(item => item.id === query.get("tool"));
  return <ClientSessionGate allowRoles={["SYSTEM_ADMIN"]}>{() => srp ? <SecurityWorkspace desk /> : catalog ? <CatalogPilot /> :
    unifiedInvites ? <WorkspaceInvitations /> :
    invitationDrafts ? <UnifiedInvitations verifyPtg={verifyPtg} verifySales={verifySales} /> :
    centralPromotion && centralAvailable ? <>
      <section className="admin-card"><CampaignReferenceReview/><Link href="/data-desk/?mode=promotion-pdf">Return to existing Promotion PDF Import</Link>
        <p><strong>Controlled central registry release.</strong> This tool stores offers once in the central registry. It does not replace existing PTG selling prices or create Sales Tracker branch records. Do not assume central-only offers are active in other applications until their integrations are released.</p></section>
      <PromotionRegistryConverter verifyPtg={verifyPtg} />
    </> :
    promotionPdf ? <>
      {centralAvailable && <section className="admin-card"><p><strong>Promotion PDF Import 3.0 — central registry pilot.</strong> Review and import centrally without changing the existing importer.</p><Link href="/data-desk/?mode=promotion-registry">Open central promotion registry</Link></section>}
      <PromotionPdfConverter verifyPtg={verifyPtg} verifySales={verifySales} />
    </> :
    subdealerPdf ? <main className="ptg-main shell admin-shell">
      <section className="hero admin-hero">
        <p className="eyebrow">PRICE MEMO MANAGEMENT</p>
        <h1>SUBDEALER MEMO IMPORTER</h1>
        <p className="intro">Review subdealer PDF prices before importing them. Higher numeric memo IDs supersede older prices for matching barcodes.</p>
      </section>
      <SubdealerMemoImporter />
    </main> :
    <BatchImport key={tool?.id ?? "unified"} tool={tool} verifyPtg={verifyPtg} verifySales={verifySales} />}</ClientSessionGate>;
}

export default function DataDeskPage() {
  return <Suspense fallback={null}><DataDeskView /></Suspense>;
}


