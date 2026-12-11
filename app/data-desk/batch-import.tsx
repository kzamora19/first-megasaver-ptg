"use client";

import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import { withBasePath } from "@/lib/base-path";
import { invokePtgData } from "@/lib/ptg/edge-api";
import { parsePriceMemo } from "@/lib/price-memos/parse-price-memo";
import { buildBatchPlan, prepareBatchSalesRecovery, normalizeSalesImportPayload, isPromotionPdfWorkbook, loadBatchEngine, runBatch, canRecoverBatchJob, reopenReceiptJobs, batchJournalKey, batchReviewFingerprint, readBatchJournal, beginBatchJournal, finishBatchJournal, salesOperations, inventoryOperations, isInventoryOperation, usesSalesDestination, sourceDivisions,
  type BatchJob, type Branch, type DeskSalesTool, type Issue, type Operation, type SalesOperation, type Sheet, type Source, type StockContinuation, type ClassificationEvidence } from "@/lib/ptg/batch-import";

const writes = process.env.NEXT_PUBLIC_PTG_ENABLE_BATCH_IMPORT_WRITES === "true";
const labels: Record<Operation, string> = {
  "classification-fill": "Sales Tracker · Fill missing classifications only (memo / forecast evidence)",
  catalog: "Sales Tracker catalog · explicit catalog corrections", sales: "Sales database", daily: "Daily monitoring",
  inventory: "Live inventory · paired quantity and serial reports", "inventory-catalog": "Add missing products to all Sales Tracker branches", "ptg-quantities": "Branchline reference quantities · all report locations", "ptg-catalog": "Branchline Product Master · explicit catalog corrections", "ptg-memos": "Branchline price memos",
};
const formatDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" });
const snapshotTime = (value: string) => value ? value + (value.length === 16 ? ":00" : "") + "+08:00" : "";
type Scope = { userId: string; branches: Branch[] };
type Access = { scope: Scope; client: SupabaseClient };
type Review = { jobs: BatchJob[]; issues: Issue[]; scope?: Scope; inventory: boolean };
type Props = { acquireWrite?:()=>()=>void; intakeFiles?: File[]; tool?: DeskSalesTool; verifyPtg: (id: string) => Promise<void>; verifySales: () => Promise<Access> };
const message = (error: unknown) => error instanceof Error ? error.message : "The batch could not be processed.";
const promotionWorkbookMessage = "This Excel export is for review. Open Promotion PDF Import and upload the original PDFs to import the offers.";

async function readScope(client: SupabaseClient, table: string, columns: string, branches: Branch[]) {
  const rows: unknown[] = [];
  for (let first = 0; ; first += 1000) {
    const response = await client.from(table).select(columns).in("branch_id", branches.map(branch => branch.id))
      .order("branch_id").order("barcode").range(first, first + 999);
    if (response.error) throw new Error("Could not verify the current Sales Tracker catalog or inventory.");
    const page = response.data ?? [];
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

export default function BatchImport({ tool, verifyPtg, verifySales, intakeFiles, acquireWrite }: Props) {
  const [sessionId] = useState(getPtgAppSessionId);
  const [sources, setSources] = useState<Source[]>([]);
  const [disabledSources, setDisabledSources] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [selectedOperations, setOperations] = useState<Operation[]>([]);
  const operations: Operation[] = tool?.operation ? [tool.operation,...(tool.operation==="inventory"?selectedOperations.filter(op=>op!=="inventory"&&isInventoryOperation(op)):[])] : selectedOperations;
  const [branches, setBranches] = useState<Branch[]>([]);
  const [approvedContinuations, setApprovedContinuations] = useState<StockContinuation[]>([]);
  const [divisionMap, setDivisionMap] = useState<Record<string, string>>({});
  const [today] = useState(() => formatDate.format(new Date()));
  const [asOf, setAsOf] = useState(today);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState<Review>();
  const [confirm, setConfirm] = useState(false);
  const [inventoryConfirm, setInventoryConfirm] = useState(false);
  const busy = useRef(false);
  const [parsers, setParsers] = useState<Awaited<ReturnType<typeof loadBatchEngine>>>();
  const [journalKey,setJournalKey]=useState("");
  const [journalPending,setJournalPending]=useState(false);
  const [classificationSearch,setClassificationSearch]=useState("");
  const [classificationPage,setClassificationPage]=useState(1);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      try{
        const key=await batchJournalKey(sessionId);
        if(!active)return;
        setJournalKey(key);
        setJournalPending(!!readBatchJournal(window.sessionStorage,key));
      }catch(failure){if(active){setJournalPending(true);setError(message(failure));}}
    })();
    return ()=>{active=false;};
  },[sessionId]);
  const included = sources.filter(source => !disabledSources.includes(source.file.name));
  const sheets = included.flatMap(source => source.sheets).filter(sheet => !excluded.includes(sheet.id));
  const centralInventory=operations.some(isInventoryOperation);
  const inventorySheets = centralInventory
    ? sheets.filter(sheet => sheet.config.role==="inventory" || (operations.includes("inventory")&&sheet.config.role==="serials")) : [];
  const stockSheets=inventorySheets.filter(sheet=>sheet.config.role==="inventory");
  const continuations=stockSheets.length===1 && typeof parsers?.engine.stockBarcodeContinuations==="function" ? parsers.engine.stockBarcodeContinuations(stockSheets[0]) : [];
  const singlePair = inventorySheets.length === 2 &&
    new Set(inventorySheets.map(sheet => sheet.config.role)).size === 2 &&
    inventorySheets.every(sheet => parsers?.engine.sourceLocations([sheet]).length === 1);
  const inventoryDates = new Set(inventorySheets.map(sheet => sheet.config.reportDate));
  const sharedSnapshot = inventoryDates.size === 1 ? inventorySheets[0].config.reportDate : "";
  const divisions = operations.includes("sales") ? sourceDivisions(sheets) : [];
  const started = review?.jobs.some(job => job.state !== "pending") ?? false;
  const uncertain = review?.jobs.some(job => job.state === "verify") ?? false;
  const recoverable=uncertain&&!!review?.jobs.some(canRecoverBatchJob)&&!review.jobs.some(job=>job.state==="verify"&&!canRecoverBatchJob(job));
  const blockingIssues = review?.issues.filter(issue => issue.severity === "ERROR") ?? [];
  const otherIssues = review?.issues.filter(issue => issue.severity !== "ERROR") ?? [];
  const savedCount = review?.jobs.filter(job => job.state === "saved").length ?? 0;
  const skippedCount = review?.jobs.filter(job => job.state === "skipped").length ?? 0;
  const finished = !!review?.jobs.length && savedCount + skippedCount === review.jobs.length;

  const classificationRows=(review?.jobs??[]).filter(job=>job.sales?.rpc==="branchline_fill_missing_classifications").flatMap(job=>job.sales!.params.p_items as ClassificationEvidence[]);
  const matchingClassification=classificationRows.filter(row=>[row.barcode,row.brand,row.category,row.sub_category,row.evidence].some(value=>value.toLowerCase().includes(classificationSearch.trim().toLowerCase())));
  const classificationPages=Math.max(1,Math.ceil(matchingClassification.length/50));
  const shownClassificationPage=Math.min(classificationPage,classificationPages);
  function invalidate() {
    setClassificationSearch("");setClassificationPage(1);
    setReview(undefined);
    setConfirm(false);
    setInventoryConfirm(false);
    setError("");
  }

  async function inspect(files: File[]) {
    if (!files.length || busy.current) return;
    invalidate();
    setSources([]); setExcluded([]); setDisabledSources([]); setApprovedContinuations([]); setDivisionMap({});
    if (files.length > 80 || files.reduce((total, file) => total + file.size, 0) > 160 * 1024 * 1024 ||
      new Set(files.map(file => file.name)).size !== files.length) {
      setError("Choose up to 80 uniquely named source files, 160 MB combined.");
      return;
    }
    busy.current = true;
    setProgress("Checking your PTG session…");
    try {
      await verifyPtg(sessionId);
      const [xlsx, engine] = await Promise.all([import("xlsx"), loadBatchEngine()]);
      setParsers(engine);
      const next: Source[] = [];
      for (const [index, file] of [...files].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).entries()) {
        setProgress("Inspecting file " + (index + 1) + " of " + files.length + "…");
        try {
          if (!/\.(xlsx|xls|xlsm|csv)$/i.test(file.name) || file.size > 20 * 1024 * 1024) {
            throw new Error("Use an original Excel or CSV source, up to 20 MB per file.");
          }
          const book = xlsx.read(await file.arrayBuffer(), { type: "array", raw: true });
          if (isPromotionPdfWorkbook(book)) throw new Error(promotionWorkbookMessage);
          const detected = engine.engine.inspectWorkbook(book, file.name, String(index), xlsx)
            .filter(sheet => sheet.rows.some(row => row.some(value => String(value ?? "").trim())));
          if (!detected.length) throw new Error("No readable worksheet was found.");
          next.push({ file, sheets: detected });
        } catch (failure) { next.push({ file, sheets: [], error: message(failure) }); }
      }
      setSources(next);
      if (next.some(source => source.error === promotionWorkbookMessage)) setError(promotionWorkbookMessage);
      if (tool?.operation && !branches.length && next.some(source => source.sheets.length)) {
        setProgress("Checking Sales Tracker permissions…");
        setBranches((await verifySales()).scope.branches);
      }
    } catch (failure) { setError(message(failure)); }
    finally { busy.current = false; setProgress(""); }
  }

  async function selectOperation(operation: Operation, checked: boolean) {
    if (busy.current) return;
    invalidate();
    setOperations(current => checked ? [...current, operation] : current.filter(item => item !== operation));
    if (!checked || !usesSalesDestination(operation) || branches.length) return;
    busy.current = true; setProgress("Checking Sales Tracker permissions…");
    try { setBranches((await verifySales()).scope.branches); }
    catch (failure) { setOperations(current => current.filter(item => item !== operation)); setError(message(failure)); }
    finally { busy.current = false; setProgress(""); }
  }

  function configure(id: string | string[], patch: Partial<Sheet["config"]>) {
    invalidate();
    const ids = typeof id === "string" ? [id] : id;
    setSources(current => current.map(source => ({ ...source, sheets: source.sheets.map(sheet =>
      ids.includes(sheet.id) ? { ...sheet, config: { ...sheet.config, ...patch } } : sheet) })));
  }

  async function prepare() {
    if (!parsers || !operations.length || busy.current) return;
    invalidate(); busy.current = true; setProgress("Checking destinations and preparing the review…");
    const { engine, apis } = parsers;
    try {
      await verifyPtg(sessionId);
      const badSource = included.find(source => source.error);
      if (badSource) throw new Error("Correct or exclude " + badSource.file.name + " before reviewing.");
      if (!sheets.length) throw new Error("Include at least one readable worksheet.");
      const unrecognized = sheets.find(sheet => sheet.config.role === "unknown");
      if (unrecognized) throw new Error("Exclude or correct the unrecognized sheet " + unrecognized.file + " / " + unrecognized.name + ".");
      const selectedSales = operations.filter(operation => salesOperations.includes(operation as SalesOperation)&&operation!=="inventory") as SalesOperation[];
      const access = operations.some(usesSalesDestination) ? await verifySales() : undefined;
      const branchList = access?.scope.branches ?? [];
      if (access && !branches.length) {
        setBranches(branchList);
        if (divisions.length || operations.includes("daily")) {
          setError("Sales Tracker access verified. Finish the branch settings below, then choose Extract and review again.");
          return;
        }
      }
      const needed = [...new Set([...selectedSales, ...(operations.includes("ptg-catalog") ? ["catalog" as const] : [])])];
      const [knownProducts, knownStock] = await Promise.all([
        access && (selectedSales.includes("catalog") || operations.includes("inventory"))
          ? readScope(access.client, "products", "branch_id,barcode,brand,model_description", branchList) : [],
        access && operations.includes("inventory")
          ? readScope(access.client, "inventory_stock", "branch_id,barcode,serialized", branchList) : [],
      ]);
      // Stock report identity is handled by the central insert-only route; it must
      // never become an accidental catalog correction or historical price source.
      const genericSheets=sheets.filter(s=>!["inventory","serials"].includes(s.config.role));
      const preview = needed.length ? engine.prepareImport(genericSheets, { branches: branchList, operations: needed, asOf, today,
        locationMap:{}, divisionMap, knownProducts, knownStock }, apis) : undefined;
      if (centralInventory && (typeof engine.prepareCentralInventoryReports!=="function" ||
          typeof engine.createCentralInventoryJobs!=="function"))
        throw Error("Unified Inventory 2.0 parser is not available. Reload after the coordinated release. No data saved.");
      const central=centralInventory?engine.prepareCentralInventoryReports(sheets,{branches:branchList,today,
        live:operations.includes("inventory"),references:operations.includes("ptg-quantities"),
        catalog:operations.includes("inventory-catalog"),knownStock,knownCatalog:knownProducts,
        confirmedContinuations:approvedContinuations},apis.inventory):undefined;
      const memos = [];
      if (operations.includes("ptg-memos")) {
        for (const source of included) {
          if (!sheets.some(sheet => sheet.id === source.sheets[0]?.id && sheet.config.role === "memo")) continue;
          try {
            const parsed = await parsePriceMemo(source.file);
            if (!parsed.period || parsed.memoId.startsWith("NO-MEMO-NUMBER-")) throw new Error("A memo number and covered period are required.");
            memos.push({ name: source.file.name, parsed });
          }
          catch (failure) { throw new Error(source.file.name + ": " + message(failure)); }
        }
      }
      if(operations.includes("classification-fill")&&operations.includes("catalog"))throw Error("Choose fill-only classifications OR explicit Sales Tracker catalog corrections, not both.");
      let classification:ReturnType<typeof engine.prepareClassificationEvidence>|undefined;
      if(operations.includes("classification-fill")){
        if(!access||typeof engine.prepareClassificationEvidence!=="function")throw Error("Protected classification parser unavailable.");
        const cap=await access.client.rpc("branchline_unified_inventory_v2_capability");
        if(cap.error||cap.data?.classification_fill_only!==true||cap.data?.classification_category_only!==true||cap.data?.preserves_dependent_history!==true)throw Error("Protected classification writer unavailable.");
        classification=engine.prepareClassificationEvidence(genericSheets,asOf>today?today:asOf);
        // Do not remove no-op evidence from the reviewed plan: its identity
        // must remain stable even if prior parts committed before reload.
        let eligible=0,brand=0,category=0,sub=0;
        for(let i=0;i<classification.rows.length;i+=200){
          const {data,error}=await access.client.rpc("branchline_classification_review",{p_items:classification.rows.slice(i,i+200),p_apply:false});
          if(error||!data||![data.rows,data.brand_fields,data.category_fields,data.subcategory_fields].every(v=>Number.isSafeInteger(v)&&v>=0))throw Error("Classification dry run unavailable.");
          eligible+=data.rows;brand+=data.brand_fields;category+=data.category_fields;sub+=data.subcategory_fields;
        }
        classification.issues.unshift({severity:"INFO",message:"Current fill-only preview: "+eligible+" eligible branch rows; "+brand+" brands, "+category+" categories, "+sub+" subcategories. Other fields remain unchanged. Products newly added in this same batch may also qualify."});
      }
      const plan = buildBatchPlan(engine, preview, operations, memos, branchList, () => crypto.randomUUID(),central,included.map(source=>source.file.name),classification);
      setReview({ ...plan, scope: access?.scope, inventory: operations.includes("inventory") });
    } catch (failure) { setError(message(failure)); }
    finally { busy.current = false; setProgress(""); }
  }

  async function save(recover=false) {
    if (!writes || !review || !parsers || !confirm || busy.current || (uncertain && !(recover&&recoverable)) ||
      review.issues.some(issue => issue.severity === "ERROR") || (review.inventory && !inventoryConfirm)) return;
    const { engine } = parsers;
    busy.current = true; setProgress("Importing reviewed data…");
    let salesClient: SupabaseClient | undefined;
    let releaseWrite:(()=>void)|undefined;
    try {
      releaseWrite=acquireWrite?.();
      const jobsToRun=recover?reopenReceiptJobs(review.jobs):review.jobs;
      const authorizeSales = async () => {
        await verifyPtg(sessionId);
        const access = await verifySales();
        if (JSON.stringify(access.scope) !== JSON.stringify(review.scope)) throw new Error("Sales Tracker account or branch scope changed. Start a new review.");
        return access.client;
      };
      if(review.jobs.some(job=>job.key.startsWith("inventory-v2-")||job.sales?.rpc==="branchline_fill_missing_classifications")){
        const client=await authorizeSales();
        const {data,error}=await client.rpc("branchline_unified_inventory_v2_capability");
        if(error || data?.version!==2 || data?.catalog_insert_only!==true || data?.reference_receipts!==true || data?.preserves_dependent_history!==true || (review.jobs.some(job=>job.sales?.rpc==="branchline_fill_missing_classifications")&&(data?.classification_fill_only!==true||data?.classification_category_only!==true)))
          throw Error("Unified Inventory 2.0 server is not ready. No import steps started. Use the existing fallback only after reviewing its scope.");
      }
      if(review.jobs.some(job=>job.ptg?.body.action==="master-import-reviewed")){
        await verifyPtg(sessionId);
        const result=await invokePtgData("ptg-products",{action:"master-import-capability"});
        const capability=result.capability as {version?:number;receipt_parts?:number}|undefined;
        if(capability?.version!==1||capability.receipt_parts!==25)
          throw Error("Branchline catalog receipt service is not ready. No import steps started.");
      }
      if(review.jobs.some(job=>job.ptg?.body.action==="import-reviewed")){
        const result=await invokePtgData("ptg-memos",{action:"memo-capability"});
        const capability=result.capability as {version?:number;skip_only?:boolean;typed_identity?:boolean}|undefined;
        if(capability?.version!==1||capability.skip_only!==true||capability.typed_identity!==true)throw Error("Reviewed regular/kiosk memo writer is unavailable. No import steps started.");
      }
      const key=journalKey||await batchJournalKey(sessionId);
      const fingerprint=await batchReviewFingerprint(review.jobs,review.scope);
      beginBatchJournal(window.sessionStorage,key,fingerprint,review.jobs.length);
      setJournalPending(true);
      const recovered = await prepareBatchSalesRecovery(engine, review.jobs, async (name, params) => {
        const client = await authorizeSales();
        return client.rpc(name, params);
      });
      let finalJobs=jobsToRun;
      await runBatch(jobsToRun, async job => {
        await verifyPtg(sessionId);
        if (job.target === "sales") {
          salesClient = await authorizeSales();
        }
      }, async job => {
        if (job.sales && salesClient) {
          const recoveredJob = recovered.get(job.key);
          if (!recoveredJob?.receipt) throw Error("Missing Sales Tracker import receipt. No direct write was attempted.");
          const item = { ...recoveredJob };
          try { await engine.executeImportJobs([item], async (name, params, receipt) => {
            if (!receipt) throw Error("Missing Sales Tracker import receipt.");
            const client = await authorizeSales();
            return client.rpc("branchline_import_plan_step", {
              p_plan: receipt.plan, p_index: receipt.index, p_operation: name,
              p_payload: normalizeSalesImportPayload(params),
            });
          }); }
          catch (failure) { if (item.status === "pending") return { state: "blocked", detail: message(failure) }; throw failure; }
          if (item.status !== "done") throw new Error("Sales Tracker did not confirm the result.");
          if(job.sales.rpc==="branchline_fill_missing_classifications"){const counts=item.result as {rows?:number;brand_fields?:number;category_fields?:number;subcategory_fields?:number};if(!counts||![counts.rows,counts.brand_fields,counts.category_fields,counts.subcategory_fields].every(v=>Number.isSafeInteger(v)&&Number(v)>=0))throw Error("Classification receipt counts unavailable.");return {state:"saved",detail:counts.rows+" branch rows; "+counts.brand_fields+" brands, "+counts.category_fields+" categories, "+counts.subcategory_fields+" subcategories"};}
        } else if (job.ptg) {
          try {
            const result = await invokePtgData(job.ptg.functionName, job.ptg.body);
            if(job.ptg.body.action==="master-import-reviewed"){
              const receipt=result.receipt as {receiptId?:string;products?:number;recovered?:boolean}|undefined;
              if(!receipt||typeof receipt.receiptId!=="string"||receipt.products!==(job.ptg.body.rows as unknown[]).length)
                throw Error("Branchline catalog receipt could not be verified.");
              return {state:"saved",detail:(receipt.recovered?"Recovered":"Committed")+" receipt "+receipt.receiptId};
            }
            if(job.ptg.body.action==="import-reviewed"&&typeof (result.receipt as {receiptId?:string}|undefined)?.receiptId!=="string")throw Error("Memo receipt could not be verified.");
            if (!result.summary) throw new Error("Branchline did not confirm the result.");
            if ((result.summary as { skipped?: boolean }).skipped === true) return { state: "skipped", detail: "Memo identifier already exists. No memo was overwritten; use the individual memo review to compare its contents." };
          } catch (failure) {
            if (failure instanceof Error && "status" in failure && [400, 401, 403, 429].includes(Number(failure.status))) {
              return { state: "blocked", detail: message(failure) };
            }
            throw failure;
          }
        } else throw new Error("The destination could not be verified.");
        return { state: "saved", detail: undefined };
      }, jobs => {finalJobs=jobs;setReview({ ...review, jobs });});
      if(finishBatchJournal(window.sessionStorage,key,fingerprint,finalJobs))setJournalPending(false);
    } catch (failure) { setError(message(failure)); }
    finally { releaseWrite?.();busy.current = false; setProgress(""); setConfirm(false); setInventoryConfirm(false); }
  }

  const branchOptions = branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>);
  const branchSelect = (value: string, onChange: (id: string) => void) => <select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Choose a branch</option>{branchOptions}
  </select>;
  const list: readonly Operation[] = tool?.operation==="inventory"?inventoryOperations:[...new Set<Operation>([...salesOperations,...inventoryOperations,"ptg-catalog","ptg-memos","classification-fill"])];
  return <main className="ptg-main">
    <h1>{tool?.label ?? "Unified Importer 2.0"}</h1>
    <p>{tool
      ? "Choose your original Excel or CSV downloads and review the extracted records for Sales Tracker here in Data Desk. A Sales Tracker administrator session is required."
      : "Inspect the original Excel or CSV downloads together, then review the extracted records for Branchline and Sales Tracker. Existing specialized import tools remain available."}</p>
    {!writes && <p role="status"><strong>Dry run only.</strong> {tool
      ? "This build prepares the import without saving to Sales Tracker."
      : "This build prepares the import without saving to either app."}</p>}
    {journalPending&&<section className="admin-card" role="status">
      <h2>Earlier workbook import recovery</h2>
      <p>An unfinished import marker was found for this session. Reload the same source files and review settings to recover the original receipts. A different request cannot be published until the previous results have been independently reconciled.</p>
      {!started&&<button type="button" className="admin-button" disabled={!!progress||!journalKey} onClick={()=>{
        if(!window.confirm("Confirm that you independently checked all previous destination results and no earlier import is running. Clear only the local recovery marker? Server receipts and business data will remain unchanged."))return;
        try{window.sessionStorage.removeItem(journalKey);setJournalPending(false);setError("");}catch(failure){setError(message(failure));}
      }}>Clear marker after manual reconciliation</button>}
    </section>}
    <section className="admin-card"><fieldset disabled={!!progress || started}>
      <legend>Source files and destinations</legend>
      {tool?.operation === "inventory" && <p><a className="admin-button" href={withBasePath("/data-desk/?tool=inventory&report=all-locations")}>Stock quantities report · All locations</a></p>}
      {intakeFiles ? <button className="admin-button" type="button" disabled={!!progress||sources.length>0} onClick={()=>void inspect(intakeFiles)}>Inspect {intakeFiles.length} routed workbook / CSV source(s)</button> : <label className="upload-drop"><input type="file" multiple accept=".xlsx,.xls,.xlsm,.csv"
        onChange={event => void inspect(Array.from(event.target.files ?? []))} /><strong>Choose original source files</strong>
        <span>Up to 80 files · 20 MB each · 160 MB combined</span></label>}
      {!tool && <p><a className="admin-link" href={withBasePath("/data-desk/?mode=promotion-pdf")}>Promotion PDF Import</a>{" · "}<a className="admin-link" href={withBasePath("/data-desk/?mode=subdealer")}>Subdealer Memo Import</a>{" · "}<a className="admin-link" href={withBasePath("/data-desk/?mode=catalog")}>Cross-App Catalog Review</a></p>}
      {sources.length > 0 && <>
        {(!tool?.operation || tool.operation==="inventory") && <>
          <h2>What should this batch import?</h2>
          {sheets.some(s=>s.config.role==="forecast")&&<p><strong>Annual Sales Forecast detected.</strong> Use these reports for catalog classification and SRP evidence. Monthly totals, costs, forecasts and current-inventory columns are not sales transactions or live stock snapshots.</p>}
          {sheets.some(s=>s.config.role==="memo")&&<p><strong>Price memos detected.</strong> Regular and kiosk formats remain separate even when their printed memo number is identical.</p>}
          {stockSheets.length===1&&<p><strong>Quantity report detected.</strong> Reference quantities cover all included locations. Live inventory requires complete matching serialized coverage.</p>}
          {list.map(operation => <p key={operation}><label><input type="checkbox" checked={operations.includes(operation)} disabled={tool?.operation===operation}
            onChange={event => void selectOperation(operation, event.target.checked)} /> {labels[operation]}</label></p>)}
          <label>Pricing as of <input type="date" value={asOf} onChange={event => { setAsOf(event.target.value); invalidate(); }} /></label>
        </>}
        <details><summary>{sources.length} source files · {sheets.length} included worksheets</summary>
          {sources.map(source => <div key={source.file.name}>
            <p><label><input type="checkbox" checked={!disabledSources.includes(source.file.name)} onChange={event => {
              setDisabledSources(current => event.target.checked ? current.filter(name => name !== source.file.name) : [...current, source.file.name]); invalidate();
            }} /> {source.file.name}</label>{source.error && <span> · {source.error}</span>}</p>
            {!disabledSources.includes(source.file.name) && source.sheets.map(sheet => <details key={sheet.id}>
              <summary>{sheet.name} · {parsers?.engine.TYPES[sheet.config.role] ?? sheet.config.role} · {sheet.rows.length} source rows</summary>
              <label><input type="checkbox" checked={!excluded.includes(sheet.id)} onChange={event => {
                setExcluded(current => event.target.checked ? current.filter(id => id !== sheet.id) : [...current, sheet.id]); invalidate();
              }} /> Include this worksheet</label>
              {sheet.config.role === "daily" && operations.includes("daily") && <div>
                <p><label>Branch {branchSelect(sheet.config.branch, branch => configure(sheet.id, { branch }))}</label></p>
                <p><label>Year <input type="number" value={sheet.config.year} onChange={event => configure(sheet.id, { year: event.target.value })} /></label>{" "}
                  <label>Cutoff <input type="date" value={sheet.config.cutoff} onChange={event => configure(sheet.id, { cutoff: event.target.value })} /></label></p>
              </div>}
              {sheet.config.role === "forecast" && <p><label>Forecast year <input type="number" value={sheet.config.forecastYear}
                onChange={event => configure(sheet.id, { forecastYear: event.target.value })} /></label></p>}
              {centralInventory && inventorySheets.includes(sheet) && <div>
                {sheet.config.role === "inventory" && <p><label><input type="checkbox" checked={sheet.config.blankZero}
                  onChange={event => configure(sheet.id, { blankZero: event.target.checked })} /> Blank quantities mean zero in this source</label></p>}
                {sheet.config.role === "serials" && <p><label>Received-date order <select value={sheet.config.dateOrder} onChange={event => configure(sheet.id, { dateOrder: event.target.value })}>
                  <option value="mdy">MM/DD/YYYY</option><option value="dmy">DD/MM/YYYY</option></select></label></p>}
              </div>}
            </details>)}
          </div>)}
        </details>
        {centralInventory && <p>Live stock is matched by verified branch identity only; branches without matching serial coverage are left unchanged. Reference quantities include all report locations if selected.</p>}
        {divisions.length > 0 && <h2>Match sales divisions to a Sales Tracker branch</h2>}
        {divisions.map(division => <p key={division}><label>Sales division {division} {branchSelect(divisionMap[division] ?? "", id => {
          setDivisionMap(current => ({ ...current, [division]: id })); invalidate();
        })}</label></p>)}
        {continuations.length>0 && <fieldset>
          <legend>Missing barcode continuation review</legend>
          <p>Confirm only if every displayed continuation belongs to the preceding barcode.</p>
          <ul>{continuations.map(c=><li key={c.row}>Row {c.row} → {c.barcode} · {c.previousDescription} / {c.description}</li>)}</ul>
          <label><input type="checkbox" checked={JSON.stringify(approvedContinuations)===JSON.stringify(continuations)}
            onChange={event=>{setApprovedContinuations(event.target.checked?continuations:[]);invalidate();}}/> I verified every continuation row</label>
        </fieldset>}
        {inventorySheets.length > 0 && <fieldset>
          <legend>Inventory snapshot and coverage</legend>
          {stockSheets.length===1&&stockSheets[0].reportDate&&inventorySheets.some(s=>s.config.role==="serials")&&<div>
            <p>Quantity snapshot: {stockSheets[0].reportDate.slice(0,19).replace("T"," ")} Philippine time. Serial reports may have been generated a few seconds later.</p>
            <button type="button" className="admin-button" onClick={()=>{if(window.confirm("Use the printed quantity timestamp as the shared snapshot cutoff? Confirm there were no stock changes between the reports."))configure(inventorySheets.map(s=>s.id),{reportDate:stockSheets[0].reportDate});}}>Use quantity report timestamp for paired review</button>
          </div>}
          {singlePair ? <>
            <ul>{inventorySheets.map(sheet => <li key={sheet.id}>
              {sheet.file} · Printed timestamp {sheet.reportDate ? sheet.reportDate.slice(0, 19).replace("T", " ") : "unavailable"}
            </li>)}</ul>
            <p>Confirm the cutoff both reports represent. If stock changed between reports, use a fresh pair.</p>
            <p><label>Snapshot time (Philippine time) <input type="datetime-local" step="1" value={sharedSnapshot.slice(0, 19)}
              onChange={event => configure(inventorySheets.map(sheet => sheet.id), { reportDate: snapshotTime(event.target.value) })} /></label></p>
            <p><label><input type="checkbox" checked={inventorySheets.every(sheet => sheet.config.complete)}
              onChange={event => configure(inventorySheets.map(sheet => sheet.id), { complete: event.target.checked })} /> Both reports are complete for their covered locations</label></p>
          </> : inventorySheets.map(sheet => <div key={sheet.id}>
            <p><strong>{sheet.file} · {sheet.name}</strong> · Printed timestamp {sheet.reportDate ? sheet.reportDate.slice(0,19).replace("T"," ") : "unavailable"}</p>
            <p><label>Snapshot time (Philippine time) <input type="datetime-local" step="1" value={sheet.config.reportDate.slice(0, 19)}
              onChange={event => configure(sheet.id, { reportDate: snapshotTime(event.target.value) })} /></label></p>
            <p><label><input type="checkbox" checked={sheet.config.complete} onChange={event => configure(sheet.id, { complete: event.target.checked })} /> Report is complete for its included branches</label></p>
          </div>)}
        </fieldset>}
        <p><button className="admin-button" type="button" disabled={!operations.length || !sheets.length} onClick={() => void prepare()}>Extract and review</button></p>
      </>}
    </fieldset>
    {progress && <p role="status">{progress}</p>}
    {error && <p role="alert">{error}</p>}
    </section>
    {review && <section className="admin-card">
      <h2>Review destination and scope</h2>
      {!started && <p role="status">{blockingIssues.length
        ? "Nothing saved. Resolve the blocking issues and review again."
        : review.jobs.length ? "Review ready. Nothing has been saved." : "Nothing saved. No import jobs were prepared."}</p>}
      {started && <p role="status">{finished ? "Import complete." : "Import results so far."} Saved: {savedCount}. Skipped: {skippedCount}.</p>}
      {finished&&review.jobs.some(job=>job.ptg?.body.action==="import-reviewed"||job.sales?.rpc==="branchline_add_inventory_catalog")&&<p><a className="admin-button" href={withBasePath("/data-desk/?mode=classification-repair")}>Review missing Sales Tracker classifications from imported memos</a></p>}
      {blockingIssues.length > 0 && <details open><summary>{blockingIssues.length} blocking issues</summary>
        <ul>{blockingIssues.slice(0, 100).map((issue, index) => <li key={index}>{issue.source_file ? issue.source_file + " · " : ""}{issue.message}</li>)}</ul>
        {blockingIssues.length > 100 && <p>Showing the first 100 blocking issues.</p>}</details>}
      {otherIssues.length > 0 && <details><summary>{otherIssues.length} review notes</summary>
        <ul>{otherIssues.slice(0, 100).map((issue, index) => <li key={index}>{issue.severity} · {issue.source_file ? issue.source_file + " · " : ""}{issue.message}</li>)}</ul>
        {otherIssues.length > 100 && <p>Showing the first 100 review notes.</p>}</details>}
      {classificationRows.length>0&&<details open><summary>Classification evidence · {classificationRows.length} barcodes</summary>
        <p>Only missing compatible fields may be filled. A blank brand or subcategory is not evidence for a replacement. Final eligibility is rechecked by the server.</p>
        <label>Search classification evidence <input type="search" value={classificationSearch} onChange={event=>{setClassificationSearch(event.target.value);setClassificationPage(1);}}/></label>
        <p>Page {shownClassificationPage} of {classificationPages} · {matchingClassification.length} matching barcodes <button type="button" disabled={shownClassificationPage<=1} onClick={()=>setClassificationPage(shownClassificationPage-1)}>Previous</button> <button type="button" disabled={shownClassificationPage>=classificationPages} onClick={()=>setClassificationPage(shownClassificationPage+1)}>Next</button></p>
        <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Barcode</th><th>Brand evidence</th><th>Category evidence</th><th>Subcategory evidence</th><th>Source</th></tr></thead><tbody>{matchingClassification.slice((shownClassificationPage-1)*50,shownClassificationPage*50).map(row=><tr key={row.barcode}><td>{row.barcode}</td><td>{row.brand||"Not supplied"}</td><td>{row.category}</td><td>{row.sub_category||"Not supplied"}</td><td>{row.evidence}</td></tr>)}</tbody></table></div></details>}
      {review.jobs.length > 0 && <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>App</th><th>Data and count</th><th>Scope</th><th>Result</th></tr></thead>
        <tbody>{review.jobs.map(job => <tr key={job.key}><td>{job.target === "sales" ? "Sales Tracker" : "Branchline"}</td>
          <td>{job.label}</td><td>{job.scope}</td><td>{job.state === "verify" ? "Check destination before retrying" : job.state}
            {job.detail && " · " + job.detail}</td></tr>)}</tbody></table></div>}
      {uncertain && <p role="alert">{recoverable?"A receipt response was not confirmed. Reconcile the same reviewed request; committed steps are not applied twice.":"A non-receipted memo response is uncertain. Check the original memo history before preparing another batch."}</p>}
      {writes && (!uncertain || recoverable) && review.jobs.some(job => job.state === "pending" || job.state === "blocked" || canRecoverBatchJob(job)) && !blockingIssues.length && <fieldset disabled={!!progress}>
        <legend>Confirm import</legend>
        <p><label><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} /> I reviewed the counts and destinations.</label></p>
        {review.inventory && <p><label><input type="checkbox" checked={inventoryConfirm} onChange={event => setInventoryConfirm(event.target.checked)} /> Replace stock only for the reviewed branches and snapshot times.</label></p>}
        <button className="admin-button" type="button" disabled={!confirm || (review.inventory && !inventoryConfirm)} onClick={() => void save(recoverable)}>
          {recoverable?"Reconcile receipts and resume":started ? "Resume remaining imports" : "Import reviewed data"}</button>
      </fieldset>}
    </section>}
  </main>;
}
