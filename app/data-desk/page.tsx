"use client";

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

function CatalogPilot() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [selected, setSelected] = useState<Destination[]>([]);
  const [review, setReview] = useState<Review>();
  const [results, setResults] = useState<ImportResults>({});
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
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
            await invokePtgData("ptg-products", { action: "master-import",
              sourceFile: review.sourceNames.length === 1 ? review.sourceNames[0] : "Data Desk · " + review.sourceNames.length + " reviewed workbooks",
              rows: review.rows });
          } catch (reason) {
            if (reason instanceof Error && "status" in reason && [400, 401, 403, 429].includes(Number(reason.status))) {
              return { state: "blocked", detail: reason.message };
            }
            throw reason;
          }
        } else {
          if (!approvedSalesClient) return { state: "blocked", detail: "Sales Tracker authorization is missing." };
          const { error: failure } = await approvedSalesClient.rpc("import_unified_products", { p_items: review.rows });
          if (failure) {
            if (/^(P0001|42501|22\w{3}|23\w{3})$/.test(failure.code)) return { state: "blocked", detail: failure.message };
            throw new Error(failure.message);
          }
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
          result.state === "saved" ? "Saved" : result.state === "blocked" ? "Blocked. " + result.detail :
          "Result uncertain. Check the destination before starting another import."}</li>;
      })}</ul>
      <div className="admin-table-wrap"><table className="admin-table">
        <thead><tr><th>Barcode</th><th>Description</th><th>Brand</th><th>Category</th><th>Subcategory</th></tr></thead>
        <tbody>{review.rows.slice(0, previewLimit).map(row => <tr key={row.barcode}>
          <td>{row.barcode}</td><td>{row.description}</td><td>{row.brand}</td><td>{row.category}</td><td>{row.sub_category}</td>
        </tr>)}</tbody>
      </table></div>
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

type HealthResult = { service: string; status: "Not checked" | "Verified" | "Unavailable" | "Not configured"; detail: string; checkedAt?: string; durationMs?: number };
const salesConfigured = !!(process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL && process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_PUBLISHABLE_KEY);
const ptgConfigured = !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

function DataDeskHealth() {
  const [sessionId] = useState(getPtgAppSessionId);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const generation = useRef(0);
  const [results, setResults] = useState<HealthResult[]>([
    { service: "PTG administrator authorization", status: "Not checked", detail: "Read-only authenticated session verification." },
    { service: "Sales Tracker catalog access", status: salesConfigured ? "Not checked" : "Not configured", detail: salesConfigured ? "Administrator and branch-scope verification." : "No separate Sales Tracker backend configured; local demo is not a connected backend." },
  ]);
  useEffect(() => () => { generation.current++; }, []);
  async function check() {
    if (running.current) return;
    running.current = true;
    const run = ++generation.current;
    setBusy(true);
    const probe = async (service: string, enabled: boolean, operation: () => Promise<unknown>, detail: string): Promise<HealthResult> => {
      if (!enabled) return { service, status: "Not configured", detail: "Backend connection not configured in this build." };
      const start = performance.now();
      const checkedAt = new Date().toISOString();
      try {
        await operation();
        return { service, status: "Verified", detail, checkedAt, durationMs: Math.round(performance.now()-start) };
      } catch {
        return { service, status: "Unavailable", detail: "Connection or required authorization could not be verified. Sign in again or review the test configuration.", checkedAt, durationMs: Math.round(performance.now()-start) };
      }
    };
    try {
      const ptg = await probe("PTG administrator authorization", ptgConfigured, () => verifyPtg(sessionId), "Active System Admin authorization verified.");
      const sales = ptg.status === "Verified"
        ? await probe("Sales Tracker catalog access", salesConfigured, verifySales, "Active administrator, catalog capability and permitted branches verified.")
        : { service: "Sales Tracker catalog access", status: "Not checked" as const, detail: "PTG administrator verification is required first." };
      if (run === generation.current && getPtgAppSessionId() === sessionId) setResults([ptg,sales]);
    } finally {
      running.current = false;
      if (run === generation.current) setBusy(false);
    }
  }
  return <main className="ptg-main shell admin-shell">
    <section className="hero admin-hero"><p className="eyebrow">DATA DESK · R6</p><h1>System Health &amp; Access Review</h1><p>Read-only connection and authorization checks for the current test session.</p></section>
    <section className="admin-card"><Link href="/data-desk/">Return to Data Desk</Link><p>Checks do not save records or report a service as healthy without a successful request. A failed check may reflect an expired session rather than an outage.</p>
      <button type="button" className="admin-button" disabled={busy} onClick={() => void check()}>{busy ? "Checking…" : "Run connection checks"}</button>
      <div className="admin-table-wrap" aria-live="polite"><table className="admin-table"><thead><tr><th>Service / check</th><th>Status</th><th>Last attempt</th><th>Response time</th><th>Details</th></tr></thead>
        <tbody>{results.map(result => <tr key={result.service}><td>{result.service}</td><td>{result.status}</td><td>{result.checkedAt ? new Date(result.checkedAt).toLocaleString() : "—"}</td><td>{result.durationMs == null ? "—" : result.durationMs + " ms"}</td><td>{result.detail}</td></tr>)}</tbody>
      </table></div>
    </section>
    <section className="admin-card"><h2>Build configuration</h2><p>Catalog saves: {writes ? "Enabled (authorization still required)" : "Disabled"}. Batch import writes: {process.env.NEXT_PUBLIC_PTG_ENABLE_BATCH_IMPORT_WRITES === "true" ? "Enabled (authorization still required)" : "Disabled"}.</p><p>Import freshness, backup verification, editor delivery and queued synchronization are not monitored by this panel yet. No status is inferred for them.</p></section>
  </main>;
}

function LocalCatalogReview() {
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
  return <main className="ptg-main shell admin-shell"><section className="hero admin-hero"><h1>Data Desk · Local review</h1><p><strong>R6 TEST ONLY.</strong> No sign-in required. Review sample catalog files with the actual catalog validation rules; no account administration, publishing or database writes.</p><Link href="/data-desk/?staging=1">Open authorized staging Data Desk</Link></section>
    <section className="admin-card"><h2>Catalog dry run</h2><p>Use synthetic files only. The workbook must have a Products sheet with Barcode, Description, Brand, Category and Subcategory.</p><button className="admin-button" disabled={busy} onClick={()=>void review(true)}>Review built-in sample</button><p><input type="file" accept=".xlsx" multiple disabled={busy} onChange={e=>{setFiles(Array.from(e.target.files??[]));setRows([]);setMessage("");}}/></p><button className="admin-button" disabled={busy||!files.length} onClick={()=>void review()}>Validate workbooks locally</button><p role="status">{busy?"Validating…":message}</p></section>
    {rows.length>0&&<section className="admin-card"><h2>{rows.length} valid sample products</h2><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Description</th><th>Brand</th><th>Category</th><th>Subcategory</th></tr></thead><tbody>{rows.slice(0,100).map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.description}</td><td>{r.brand}</td><td>{r.category}</td><td>{r.sub_category}</td></tr>)}</tbody></table></div></section>}
  </main>;
}

function DataDeskView() {
  const query = useSearchParams();
  const local = process.env.NEXT_PUBLIC_R6_TEST_MODE === "true" && query.get("staging") !== "1" && !query.get("mode") && !query.get("tool");
  const health = query.get("mode") === "health";
  const catalog = query.get("mode") === "catalog";
  const srp = query.get("mode") === "srp";
  const promotionPdf = query.get("mode") === "promotion-pdf";
  const centralPromotion = query.get("mode") === "promotion-registry";
  const centralAvailable = process.env.NEXT_PUBLIC_PTG_ENABLE_PROMOTION_REGISTRY === "true";
  const subdealerPdf = query.get("mode") === "subdealer";
  const unifiedInvites = query.get("mode") === "invitations";
  const invitationDrafts = query.get("mode") === "invitation-drafts";
  const tool = deskSalesTools.find(item => item.id === query.get("tool"));
  if(local)return <LocalCatalogReview/>;
  return <ClientSessionGate allowRoles={["SYSTEM_ADMIN"]}>{() => health ? <DataDeskHealth /> : srp ? <SecurityWorkspace desk /> : catalog ? <CatalogPilot /> :
    unifiedInvites ? <WorkspaceInvitations /> :
    invitationDrafts ? <UnifiedInvitations verifyPtg={verifyPtg} verifySales={verifySales} /> :
    centralPromotion && centralAvailable ? <>
      <section className="admin-card"><Link href="/data-desk/?mode=promotion-pdf">Return to existing Promotion PDF Import</Link>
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
    <><section className="admin-card"><Link href="/data-desk/?mode=health">System Health &amp; Access Review</Link></section><BatchImport key={tool?.id ?? "unified"} tool={tool} verifyPtg={verifyPtg} verifySales={verifySales} /></>}</ClientSessionGate>;
}

export default function DataDeskPage() {
  return <Suspense fallback={null}><DataDeskView /></Suspense>;
}


