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
import UnifiedSourceIntake from "./unified-source-intake";
import ClassificationRepair from "./classification-repair";
import { parseLocationQuantityRows, buildLocationQuantityUpdates } from "@/lib/ptg/location-quantity-import.mjs";
import PromotionPdfConverter from "./promotion-pdf-converter";
import PromotionRegistryConverter from "./promotion-registry-converter";
import SubdealerMemoImporter from "@/app/price-memos/subdealer/subdealer-memo-importer";
import UnifiedInvitations from "./unified-invitations";
import WorkspaceInvitations from "./workspace-invitations";
import SecurityWorkspace from "@/app/admin/accounts/security-workspace";
import { deskSalesTools } from "@/lib/ptg/batch-import";
import { recoverSalesCatalog } from "@/lib/ptg/catalog-recovery.mjs";
import { reconcileCatalogRows,type CatalogComparison } from "@/lib/ptg/catalog-reconciliation.mjs";
import { combineCatalogs, destinations, readCatalog, pilotLimit, workbookLimit, reviewRowLimit, type CatalogRow, type Destination } from "@/lib/ptg/catalog-pilot";
import { journalKey, journalRecord, planCatalogParts, publishCatalogParts, reconcileUncertainParts, restorePublication, summarizePublication,
  type CatalogPart, type CatalogPublicationPlan, type CatalogPublicationState, type PartState, type PublicationHandlers } from "@/lib/ptg/catalog-publication.mjs";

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

async function ptgActor(sessionId: string) {
  await verifyPtg(sessionId);
  const { account } = await invokePtgAuth("session");
  if (!account?.username) throw new Error("The PTG System Admin could not be identified.");
  return String(account.username);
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

type Review = { sourceNames: string[]; rows: CatalogRow[]; sales?: Awaited<ReturnType<typeof verifySales>>["scope"]; plan: CatalogPublicationPlan<CatalogRow> };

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
  const [publication, setPublication] = useState<CatalogPublicationState>();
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
    setPublication(undefined);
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
      const actor = await ptgActor(sessionId) + "|" + (sales?.userId ?? "");
      const plan = await planCatalogParts({ sourceNames: files.map(file => file.name), rows, destinations: selected, actor });
      setReview({ sourceNames: files.map(file => file.name), rows, sales, plan });
      // Reopening the same reviewed workbooks resumes recorded progress; the journal holds no catalog rows.
      setPublication(restorePublication(plan, localStorage.getItem(journalKey(plan))));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The import review could not be completed.");
    } finally {
      running.current = false;
      setProgress("");
      setBusy(false);
    }
  }

  // Read-only evidence covers the first uncertain part, or a small review in full.
  function evidenceRows(){
    if(!review)return undefined;
    const uncertain=publication&&summarizePublication(review.plan,publication).uncertain[0];
    if(uncertain)return review.plan.parts[uncertain.part-1].rows;
    return review.rows.length<=pilotLimit?review.rows:undefined;
  }
  async function checkPtgDestination(){
    const checked=evidenceRows();
    if(!review||!checked||!selected.includes("ptg")||running.current)return;
    running.current=true;setBusy(true);setPtgEvidence(undefined);setError("");
    try{await verifyPtg(sessionId);const rows:object[]=[];for(const item of checked){await verifyPtg(sessionId);const data=await invokePtgData("ptg-products",{action:"master-search",q:item.barcode,field:"barcode",exact:true});if(!Array.isArray(data.products))throw Error("Product Master comparison unavailable.");rows.push(...data.products);}
      await verifyPtg(sessionId);setPtgEvidence(reconcileCatalogRows(checked,rows));
    }catch(e){setError(e instanceof Error?e.message:"Destination comparison unavailable.");}finally{running.current=false;setBusy(false);}
  }
  async function checkSalesDestination(){
    const checked=evidenceRows();
    if(!review||!checked||!review.sales||!selected.includes("sales")||running.current)return;
    running.current=true;setBusy(true);setSalesEvidence(undefined);setError("");
    const expectedScope=review.sales;
    const authorized=async()=>{await verifyPtg(sessionId);const value=await verifySales();if(JSON.stringify(value.scope)!==JSON.stringify(expectedScope))throw Error("Sales Tracker scope changed. Review again.");return value.client;};
    try{
      const current=await authorized();
      const expected=checked.map(row=>({...row,barcode:/^\d{1,7}$/.test(row.barcode)?row.barcode.padStart(8,"0"):row.barcode}));
      const evidence=[];
      for(const branch of expectedScope.branches){
        const {data,error}=await current.from("products").select("barcode,model_description,brand,category,sub_category").eq("branch_id",branch.id).eq("active",true).in("barcode",expected.map(row=>row.barcode));
        if(error||!Array.isArray(data))throw Error("Authorized Sales Tracker catalog check unavailable.");
        evidence.push({branch:branch.name,rows:reconcileCatalogRows(expected,data.map(row=>({...row,description:row.model_description})))});
      }
      await authorized();setSalesEvidence(evidence);
    }catch(e){setError(e instanceof Error?e.message:"Sales Tracker catalog check unavailable.");}finally{running.current=false;setBusy(false);}
  }
  function handlers(current: Review): PublicationHandlers<CatalogRow> {
    let approvedSalesClient: SupabaseClient | undefined;
    const key = journalKey(current.plan);
    return {
      authorize: async destination => {
        await verifyPtg(sessionId);
        if (destination !== "sales") return;
        const sales = await verifySales();
        if (JSON.stringify(sales.scope) !== JSON.stringify(current.sales)) {
          throw new Error("The Sales Tracker account or branch scope changed. Start a new review.");
        }
        approvedSalesClient = sales.client;
      },
      send: async (destination, part: CatalogPart<CatalogRow>): Promise<PartState> => {
        if (destination === "ptg") {
          try {
            const result = await invokePtgData("ptg-products", { action: "master-import-reviewed", sourceFile: part.source, rows: part.rows });
            const receipt = result.receipt as { receiptId?: string; products?: number; recovered?: boolean } | undefined;
            if (!receipt || typeof receipt.receiptId !== "string" || receipt.products !== part.rows.length) throw Error("PTG receipt could not be confirmed.");
            return { state: "saved", detail: (receipt.recovered ? "Recovered" : "Committed") + " PTG receipt " + receipt.receiptId };
          } catch (reason) {
            if (reason instanceof Error && "status" in reason && [400, 401, 403, 429].includes(Number(reason.status))) {
              return { state: "blocked", detail: reason.message };
            }
            throw reason;
          }
        }
        if (!approvedSalesClient) return { state: "blocked", detail: "Sales Tracker authorization is missing." };
        const salesClient = approvedSalesClient;
        const receipt = await recoverSalesCatalog(part.rows, (name, params) => salesClient.rpc(name, params), async () => {
          await verifyPtg(sessionId);
          const sales = await verifySales();
          if (JSON.stringify(sales.scope) !== JSON.stringify(current.sales)) throw Error("Sales Tracker scope changed; reopen the same reviewed catalog to reconcile.");
        });
        return { state: "saved", detail: (receipt.recovered ? "Recovered" : "Committed") + " Sales Tracker plan" };
      },
      update: state => {
        setPublication(state);
        if (summarizePublication(current.plan, state).complete) localStorage.removeItem(key);
        else localStorage.setItem(key, journalRecord(current.plan, state));
      },
    };
  }

  async function save() {
    if (!writes || !review || !publication || !confirmed || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await publishCatalogParts(review.plan, publication, handlers(review));
    } finally {
      running.current = false;
      setBusy(false);
      setConfirmed(false);
    }
  }

  async function reconcile() {
    if (!writes || !review || !publication || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await reconcileUncertainParts(review.plan, publication, handlers(review));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const summary = review && publication ? summarizePublication(review.plan, publication) : undefined;
  const canSave = summary?.next === "resume";
  const started = !!publication?.parts.some(part => Object.values(part).some(cell => cell?.state !== "pending"));
  const uncertain = summary?.next === "reconcile";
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
      <ul aria-live="polite">{summary && review.plan.destinations.map(destination => {
        const count = summary.counts[destination]!;
        const total = review.plan.parts.length;
        return <li key={destination}><strong>{names[destination]}</strong> · {destination === "sales"
          ? review.sales?.branches.map(branch => branch.name).join(", ") + " (" + review.rows.length * (review.sales?.branches.length ?? 0) + " catalog rows)"
          : review.rows.length + " global Product Master rows"} · {count.saved === total ? "Saved" : count.verify ? "Result uncertain. Reconcile before anything else is saved." :
          count.blocked ? "Blocked. " + (publication?.parts.map(part => part[destination]).find(cell => cell?.state === "blocked")?.detail ?? "") :
          count.saved ? "Saved " + count.saved + " of " + total + " parts" : "Ready"} · {total} receipt part{total === 1 ? "" : "s"}</li>;
      })}</ul>
      {summary && summary.oneSided.length > 0 && <details open={summary.next !== "done"}><summary>{summary.oneSided.length} part{summary.oneSided.length === 1 ? "" : "s"} saved in only one destination</summary>
        <p>The saved destination keeps its receipt. Resume to send the same part to the missing destination; nothing is sent twice.</p>
        <ul>{summary.oneSided.slice(0, 50).map(item => <li key={item.part}>Part {item.part}: saved in {item.saved.map(d => names[d]).join(", ")}; missing in {item.missing.map(d => names[d]).join(", ")}</li>)}</ul></details>}
      {summary && summary.uncertain.length > 0 && <div role="alert"><p>Uncertain result for {summary.uncertain.map(item => "part " + item.part + " (" + names[item.destination] + ")").join(", ")}. Check current records, then reconcile with the same reviewed rows. Receipts return the original result if it was already committed.</p>
        {writes && <button className="admin-button" type="button" disabled={busy} onClick={() => void reconcile()}>{busy ? "Reconciling…" : "Reconcile uncertain parts"}</button>}</div>}
      <div className="admin-table-wrap"><table className="admin-table">
        <thead><tr><th>Barcode</th><th>Description</th><th>Brand</th><th>Category</th><th>Subcategory</th></tr></thead>
        <tbody>{review.rows.slice(0, previewLimit).map(row => <tr key={row.barcode}>
          <td>{row.barcode}</td><td>{row.description}</td><td>{row.brand}</td><td>{row.category}</td><td>{row.sub_category}</td>
        </tr>)}</tbody>
      </table></div>
      {selected.includes("sales")&&evidenceRows()&&<><button type="button" className="admin-button" disabled={busy} onClick={()=>void checkSalesDestination()}>Check current Sales Tracker records (read only)</button>{salesEvidence&&<><p>Matching data is not proof of a specific transaction. Durable receipts remain authoritative.</p>{salesEvidence.map(group=><details key={group.branch}><summary>{group.branch} · {group.rows.filter(row=>row.state==="matches").length} of {group.rows.length} match</summary><table className="admin-table"><thead><tr><th>Barcode</th><th>Current evidence</th><th>Different fields</th></tr></thead><tbody>{group.rows.map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.state}</td><td>{r.fields.join(", ")||"—"}</td></tr>)}</tbody></table></details>)}</>}</>}
      {selected.includes("ptg")&&evidenceRows()&&<><button type="button" className="admin-button" disabled={busy} onClick={()=>void checkPtgDestination()}>Check current PTG records (read only)</button>{ptgEvidence&&<><p role="status">{ptgEvidence.filter(r=>r.state==="matches").length} of {ptgEvidence.length} exact current records match. This is not a transaction receipt; uncertain imports remain locked.</p><div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Current evidence</th><th>Different fields</th></tr></thead><tbody>{ptgEvidence.map(r=><tr key={r.barcode}><td>{r.barcode}</td><td>{r.state}</td><td>{r.fields.join(", ")||"—"}</td></tr>)}</tbody></table></div></>}</>}
      {review.rows.length > previewLimit && <p className="admin-muted">Showing the first {previewLimit} products. All {review.rows.length.toLocaleString("en-US")} were checked.</p>}
      {writes && canSave && <p><label><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} /> I reviewed the records and destination scope.</label>{" "}
        <button className="admin-button" type="button" onClick={() => void save()} disabled={!confirmed || busy}>
          {busy ? "Saving…" : started ? "Resume remaining parts" : "Save reviewed catalog"}
        </button></p>}
    </section>}
  </main>;
}

function LocationQuantityPreview() {
  const [report, setReport] = useState<ReturnType<typeof parseLocationQuantityRows>>();
  const [complete, setComplete] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportedAt, setReportedAt] = useState("");
  const [notice, setNotice] = useState("");
  const [sourceFile, setSourceFile] = useState("");
  const running = useRef(false);
  const [sessionId] = useState(getPtgAppSessionId);

  async function read(file?: File) {
    setReport(undefined);
    setComplete([]);
    setAcknowledged(false);
    setError("");
    setNotice("");
    setReportedAt("");
    setSourceFile("");
    if (!file) return;
    setBusy(true);
    try {
      const xlsx = await import("xlsx");
      const workbook = xlsx.read(await file.arrayBuffer(), { type: "array" });
      const sheet = workbook.Sheets.InventoryReportPerLoc ?? workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet) throw new Error("The workbook has no inventory sheet.");
      const range = xlsx.utils.decode_range(sheet["!ref"] ?? "A1");
      range.s = { r: 0, c: 0 };
      const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, range, blankrows: true });
      setReport(parseLocationQuantityRows(rows, sheet["!merges"]));
      setSourceFile(file.name);
      const heading = rows.slice(0, 8).flat().map(cell => String(cell ?? "")).join(" ");
      const printed = heading.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)\b/i);
      if (printed) {
        const [, month, day, year, hour, minute, second = "00", period] = printed;
        const hh = Number(hour) % 12 + (period.toUpperCase() === "PM" ? 12 : 0);
        setReportedAt(year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0") + "T" +
          String(hh).padStart(2, "0") + ":" + minute + ":" + second);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read the inventory workbook.");
    } finally {
      setBusy(false);
    }
  }

  const updates = report ? buildLocationQuantityUpdates(report, complete) : [];
  const hasIssues = !!(report?.totalMismatches.length || report?.unkeyedRows.length);
  async function save() {
    if (!report || !reportedAt || (hasIssues && !acknowledged) || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await verifyPtg(sessionId);
      const { client } = await verifySales();
      if (getPtgAppSessionId() !== sessionId) throw new Error("PTG session changed. Review the file again.");
      const stamp = new Date(reportedAt + "+08:00");
      if (!Number.isFinite(stamp.valueOf())) throw new Error("Enter the report date and time.");
      const locations = updates.filter(location => location.complete || location.items.length);
      if (!locations.length) throw new Error("This partial report has no quantities to save.");
      const { data, error } = await client.rpc("import_ptg_location_quantities", {
        p_reported_at: stamp.toISOString(), p_locations: locations,
      });
      if (error) throw new Error(error.message);
      setNotice("Saved quantities for " + data + " locations.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the inventory snapshot.");
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  async function updateProducts() {
    if (!report || !sourceFile || (hasIssues && !acknowledged) || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await verifyPtg(sessionId);
      const result = await invokePtgData("ptg-products", {
        action: "master-import", mode: "macsbe-names", sourceFile,
        rows: report.items.map(item => ({ barcode: item.barcode, description: item.itemName })),
      });
      setNotice("Added or updated " + result.changed + " PTG products.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the PTG product list.");
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <main className="ptg-main shell admin-shell">
    <section className="hero admin-hero">
      <p className="eyebrow">SALES TRACKER IMPORT CENTER</p>
      <h1>Inventory Counts &amp; Serials</h1>
    </section>
    <section className="admin-card" aria-label="Stock quantities report">
      <Link className="admin-button" href="/data-desk/?tool=inventory">Branch counts and serials</Link>
      <h2>Stock quantities report</h2>
      <p>Choose a MACSBE workbook to review stock across locations. Serial reports are imported per branch.</p>
      <div className="admin-form-grid">
        <label>Stock quantities report <input type="file" accept=".xls,.xlsx" disabled={busy} onChange={event => void read(event.target.files?.[0])} /></label>
        <label>Report date and time (Philippine time) <input type="datetime-local" step="1" value={reportedAt}
          disabled={busy} onChange={event => setReportedAt(event.target.value)} /></label>
      </div>
      {busy && <p role="status">Processing inventory report…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && <>
        <p><strong>{report.items.length.toLocaleString()} item codes · {report.locations.length} locations</strong></p>
        {report.unkeyedRows.length > 0 && <p role="alert">Rows without an item code will be skipped: {report.unkeyedRows.slice(0, 20).join(", ")}{report.unkeyedRows.length > 20 ? "…" : ""}.</p>}
        {report.totalMismatches.length > 0 && <p role="alert">{report.totalMismatches.length} item totals differ from their location quantities. Review the source before applying the reported cells.</p>}
        {hasIssues ? <label><input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />
          I reviewed the warnings. Use the parsed rows and save quantities as a partial update.</label>
          : <p>Mark a location complete only if the file covers its entire inventory. Partial locations preserve omitted quantities.</p>}
        <div className="admin-actions">
          <button type="button" className="admin-button primary" onClick={() => void save()} disabled={busy || !reportedAt || (hasIssues && !acknowledged)}>Save location quantities</button>
          <button type="button" className="admin-button" onClick={() => void updateProducts()} disabled={busy || (hasIssues && !acknowledged)}>Update PTG product list</button>
        </div>
        {!reportedAt && <p>Enter the report date and time to save quantities.</p>}
        <div className="admin-table-wrap" style={{ maxHeight: "45vh", overflow: "auto" }}>
          <table className="admin-table"><thead><tr><th>Location</th><th>Reported items</th><th>Complete location</th></tr></thead>
            <tbody>{updates.map(location => <tr key={location.name}>
              <td>{location.name}</td><td>{location.items.length}</td>
              <td><input type="checkbox" aria-label={location.name + " complete"}
                disabled={busy || hasIssues} checked={location.complete} onChange={event => {
                  const checked = event.target.checked;
                  setComplete(prior => checked ? [...prior, location.name] : prior.filter(name => name !== location.name));
                }} /></td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </section>
  </main>;
}

function DataDeskView() {
  const query = useSearchParams();
  const catalog = query.get("mode") === "catalog";
  const locationQuantities = query.get("mode") === "location-quantities" ||
    (query.get("tool") === "inventory" && query.get("report") === "all-locations");
  const srp = query.get("mode") === "srp";
  const promotionPdf = query.get("mode") === "promotion-pdf";
  const centralPromotion = query.get("mode") === "promotion-registry";
  const centralAvailable = process.env.NEXT_PUBLIC_PTG_ENABLE_PROMOTION_REGISTRY === "true";
  const subdealerPdf = query.get("mode") === "subdealer";
  const unifiedInvites = query.get("mode") === "invitations";
  const invitationDrafts = query.get("mode") === "invitation-drafts";
  const tool = deskSalesTools.find(item => item.id === query.get("tool"));
  return <ClientSessionGate allowRoles={["SYSTEM_ADMIN"]}>{() => locationQuantities ? <LocationQuantityPreview /> : srp ? <SecurityWorkspace desk /> : catalog ? <CatalogPilot /> : query.get("mode")==="classification-repair" ? <ClassificationRepair verifyPtg={verifyPtg} verifySales={verifySales}/> :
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
    tool || query.get("mode")==="workbook" ? <BatchImport key={tool?.id??"workbook"} tool={tool} verifyPtg={verifyPtg} verifySales={verifySales} /> : <UnifiedSourceIntake verifyPtg={verifyPtg} verifySales={verifySales}/>}</ClientSessionGate>;
}

export default function DataDeskPage() {
  return <Suspense fallback={null}><DataDeskView /></Suspense>;
}


