import type * as XLSX from "xlsx";
import type { ParsedMemo } from "../price-memos/parse-price-memo";

export function isPromotionPdfWorkbook(book: XLSX.WorkBook) {
  const index = book.Sheets["Source index"];
  return index?.A1?.v === "Worksheet" && index.B1?.v === "PDF" &&
    index.C1?.v === "Page" && index.D1?.v === "Offer rows";
}

export const salesOperations = ["catalog", "sales", "daily", "inventory"] as const;
export type SalesOperation = typeof salesOperations[number];
export const inventoryOperations = ["inventory", "inventory-catalog", "ptg-quantities"] as const;
export type InventoryOperation = typeof inventoryOperations[number];
export type Operation = SalesOperation | InventoryOperation | "ptg-catalog" | "ptg-memos";
export const usesSalesDestination = (operation: Operation) =>
  salesOperations.includes(operation as SalesOperation) || inventoryOperations.includes(operation as InventoryOperation);
export const isInventoryOperation = (operation: Operation) =>
  inventoryOperations.includes(operation as InventoryOperation);
export const deskSalesTools = [
  { id: "inventory", label: "Inventory Counts & Serials", operation: "inventory" },
  { id: "sales", label: "Sales Database", operation: "sales" },
  { id: "daily", label: "Daily Monitoring", operation: "daily" },
  { id: "sales-center", label: "Sales Tracker Import Center", operation: null },
] as const;
export type DeskSalesTool = typeof deskSalesTools[number];
export type Branch = { id: string; name: string; code: string };
export type Sheet = {
  id: string; file: string; name: string; rows: unknown[][]; reportDate?: string;
  config: {
    role: string; header: number; cols: Record<string, number>; reportDate: string;
    year: number | string; forecastYear: number | string; branch: string; cutoff: string;
    complete: boolean; blankZero: boolean; dateOrder: string;
    validFrom: string; validTo: string; memoNumber: string;
  };
};
export type Source = { file: File; sheets: Sheet[]; error?: string };
export type CatalogItem = { barcode: string; brand: string; description: string; category: string; sub_category: string; srp?: number };
export type Issue = { severity: string; message: string; source_file?: string };
export type SalesPreview = {
  valid: boolean; catalog: CatalogItem[]; issues: Issue[];
  sales: unknown[]; daily: unknown[]; inventory: unknown[];
};
export type SalesJob = { label: string; rpc: string; params: Record<string, unknown>; status: string; result?: unknown; receipt?: { plan: string; index: number } };
export type BatchJob = {
  key: string; label: string; scope: string; target: "sales" | "ptg"; state: "pending" | "saved" | "skipped" | "blocked" | "verify";
  detail?: string; promotion?: { fileDigest: string; sourceFile: string; campaign: string; memoNumber: string }; resultCounts?: { added: number; skipped: number }; sales?: SalesJob; ptg?: { functionName: string; body: Record<string, unknown> };
};
export type StockContinuation = {row:number;anchor:number;barcode:string;previousDescription:string;description:string};
export type CentralInventoryReview = {
  replacements: {branch:string;name:string;location:string;quantity:number;serialQuantity:number;items:unknown[]}[];
  skippedBranches: {branch:string;name:string;reason:string}[];
  excluded:string[]; excludedSerials:string[];
  catalogItems: {barcode:string;description:string}[];
  referenceLocations:{name:string;complete:boolean;items:{barcode:string;quantity:number}[]}[];
  reportedAt:string;source:string;confirmedContinuations:number;
};
export type Engine = {
  stockBarcodeContinuations(sheet:Sheet):StockContinuation[];
  prepareCentralInventoryReports(sheets:Sheet[],options:{
    branches:Branch[];today:string;live:boolean;references:boolean;catalog:boolean;
    knownStock?:unknown[];knownCatalog?:unknown[];confirmedContinuations:StockContinuation[];
  },inventory:unknown):CentralInventoryReview;
  createCentralInventoryJobs(review:CentralInventoryReview):SalesJob[];
  inspectWorkbook(book: XLSX.WorkBook, file: string, fileId: string, xlsx: typeof XLSX): Sheet[];
  sourceLocations(sheets: Sheet[]): string[];
  prepareImport(sheets: Sheet[], options: {
    branches: Branch[]; operations: SalesOperation[]; locationMap: Record<string, string>; divisionMap: Record<string, string>;
    asOf: string; today: string; knownProducts?: unknown[]; knownStock?: unknown[];
  }, apis: unknown): SalesPreview;
  createImportJobs(preview: SalesPreview, uuid: () => string): SalesJob[];
  executeImportJobs(jobs: SalesJob[], rpc: (name: string, params: Record<string, unknown>, receipt?: SalesJob["receipt"]) => PromiseLike<unknown>): Promise<unknown>;
  prepareDurableImportJobs(jobs: SalesJob[], rpc: (name: string, params: Record<string, unknown>) => PromiseLike<unknown>, confirmNew?: () => boolean): Promise<{jobs: SalesJob[]}>;
  TYPES: Record<string, string>;
};

const trackerPath = "/branchline/";
const loading = new Map<string, Promise<unknown>>();

function loadScript(file: string, globalName: string) {
  const globals = window as unknown as Record<string, unknown>;
  if (globals[globalName]) return Promise.resolve(globals[globalName]);
  const cached = loading.get(file);
  if (cached) return cached;
  const request = new Promise<unknown>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = trackerPath + file;
    script.onload = () => globals[globalName] ? resolve(globals[globalName]) : reject(new Error("Sales Tracker parser did not initialize."));
    script.onerror = () => reject(new Error("Could not load the Sales Tracker parser. Check your connection."));
    document.head.append(script);
  }).catch(error => { loading.delete(file); throw error; });
  loading.set(file, request);
  return request;
}

export async function loadBatchEngine() {
  const path = trackerPath + "unified-import.mjs";
  const [engine, sales, daily, inventory] = await Promise.all([
    import(/* webpackIgnore: true */ /* turbopackIgnore: true */ path) as Promise<Engine>,
    loadScript("sales-history.js", "BranchlineSalesHistory"),
    loadScript("daily-history.js", "BranchlineDailyHistory"),
    loadScript("inventory.js", "BranchlineInventory"),
  ]);
  return { engine, apis: { sales, daily, inventory } };
}

export function sourceDivisions(sheets: Sheet[]) {
  const result = new Set<string>();
  for (const sheet of sheets) {
    if (sheet.config.role !== "reference") continue;
    const index = sheet.rows[sheet.config.header]?.findIndex(value =>
      String(value).toLowerCase().replace(/[^a-z0-9]/g, "") === "divisioncode") ?? -1;
    if (index < 0) continue;
    for (const row of sheet.rows.slice(sheet.config.header + 1)) {
      const division = String(row[index] ?? "").trim().toUpperCase();
      if (division) result.add(division);
    }
  }
  return [...result].sort();
}

function catalogReceiptSource(sourceNames:string[],index:number,total:number){
  const base=sourceNames.length===1?sourceNames[0]:"Data Desk unified import · "+sourceNames.length+" source files";
  const suffix=" · part "+(Math.floor(index/25)+1)+" of "+Math.ceil(total/25);
  return base.slice(0,240-suffix.length)+suffix;
}

export function buildBatchPlan(
  engine: Engine, preview: SalesPreview | undefined, operations: Operation[],
  memos: { name: string; parsed: ParsedMemo }[], branches: Branch[], uuid: () => string,
  central?: CentralInventoryReview, sourceNames: string[] = [],
) {
  const jobs: BatchJob[] = [];
  const issues = [...(preview?.issues ?? [])];
  const sales = operations.filter(operation => salesOperations.includes(operation as SalesOperation) && !(central && operation === "inventory"));
  if (sales.length && preview?.valid) {
    const allowed = { catalog: "import_unified_products", sales: "import_unified_sales_history",
      daily: "import_daily_history_with_payments", inventory: "import_unified_inventory" };
    const permitted = new Set(sales.map(operation => allowed[operation as SalesOperation]));
    for (const [index, job] of engine.createImportJobs(preview, uuid).filter(job => permitted.has(job.rpc)).entries()) {
      const name = (id: unknown) => branches.find(branch => branch.id === id)?.name;
      const id = job.params.p_branch;
      const entries = job.params.p_sales as { branch_id?: string }[] | undefined;
      const inventory = job.rpc === "import_unified_inventory";
      const stock = job.params.p_items as { quantity?: number; serials?: unknown[] }[] | undefined;
      const scope = job.rpc === "import_unified_products" ? branches.map(branch => branch.name).join(", ")
        : id ? name(id) ?? "Unknown branch"
        : [...new Set((entries ?? []).map(row => name(row.branch_id)))].filter(Boolean).join(", ");
      const label = inventory && stock ? "Replace inventory · " + stock.length + " products · " +
        stock.reduce((total, row) => total + (row.quantity ?? 0), 0) + " units · " +
        stock.reduce((total, row) => total + (row.serials?.length ?? 0), 0) + " serialized" : job.label;
      jobs.push({ key: "sales-" + index, label,
        scope: inventory ? scope + " · " + String(job.params.p_reported_at) : scope,
        target: "sales", state: "pending", sales: job });
    }
    for (const operation of sales) {
      if (!jobs.some(job => job.sales?.rpc === allowed[operation as SalesOperation])) {
        issues.push({ severity: "ERROR", message: "No usable Sales Tracker records were found for the selected " + operation + " import." });
      }
    }
  }
  if (central) {
    for (const [index,job] of engine.createCentralInventoryJobs(central).entries()) {
      const branch = branches.find(b=>b.id===job.params.p_branch);
      const scope = branch?.name ?? (job.rpc==="branchline_add_inventory_catalog" ? branches.map(b=>b.name).join(", ") : central.referenceLocations.map(l=>l.name).join(", "));
      jobs.push({key:"inventory-v2-"+index,label:job.label,scope:scope+" · "+central.reportedAt,target:"sales",state:"pending",sales:job});
    }
    for (const entry of central.skippedBranches) issues.push({severity:"WARNING",message:entry.name+": existing live stock remains unchanged — "+entry.reason});
    if (central.excluded.length) issues.push({severity:"INFO",message:"Outside live stock replacement: "+central.excluded.join(", ")});
    if (central.excludedSerials.length) issues.push({severity:"INFO",message:"Serial locations outside live replacement: "+central.excludedSerials.join(", ")});
    if (central.confirmedContinuations) issues.push({severity:"INFO",message:central.confirmedContinuations+" reviewed continuation rows consolidated."});
  }
  if (operations.includes("ptg-catalog")) {
    const rows = preview?.catalog ?? [];
    if (!rows.length || rows.some(row => !row.barcode || !row.description || !row.brand || !row.category || !row.sub_category)) {
      issues.push({ severity: "ERROR", message: "PTG Product Master needs a barcode, description, brand, category and subcategory on every included product." });
    } else {
      for (let index = 0; index < rows.length; index += 25) {
        const catalog = rows.slice(index, index + 25).map(({ barcode, description, brand, category, sub_category }) =>
          ({ barcode, description, brand, category, sub_category }));
        jobs.push({ key: "ptg-catalog-" + index, label: catalog.length + " Product Master rows", scope: "Global catalog",
          target: "ptg", state: "pending", ptg: { functionName: "ptg-products",
            body: { action: "master-import-reviewed", sourceFile: catalogReceiptSource(sourceNames,index,rows.length), rows: catalog } } });
      }
    }
  }
  if (operations.includes("ptg-memos")) {
    if (!memos.length) issues.push({ severity: "ERROR", message: "No supported PTG price memos were selected." });
    const memoIds = new Set<string>();
    const ordered=[...memos];
    // Same printed ID: regular before kiosk, then stable source/period order.
    ordered.sort((a,b)=>a.parsed.memoId.localeCompare(b.parsed.memoId)
      || Number(a.parsed.memoType==="KIOSK_MEMO_LIST")-Number(b.parsed.memoType==="KIOSK_MEMO_LIST")
      || a.parsed.period.localeCompare(b.parsed.period)||a.name.localeCompare(b.name));
    for (const { name, parsed } of ordered) {
      const id = [parsed.memoId, parsed.period, parsed.memoType].join("|").toUpperCase();
      if (memoIds.has(id)) {
        issues.push({ severity: "ERROR", message: "The same memo and period appear twice in this batch.", source_file: name });
        continue;
      }
      memoIds.add(id);
      jobs.push({ key: "ptg-memo-" + memoIds.size, label: name + " · " + parsed.products.length + " memo products",
        scope: (parsed.memoType==="KIOSK_MEMO_LIST"?"Kiosk price memo":"Regular price memo")+" · "+parsed.memoId, target: "ptg", state: "pending", ptg: { functionName: "ptg-memos",
          body: { action: "import-reviewed", memoId: parsed.memoId, period: parsed.period, memoType: parsed.memoType,
            sourceFile: name, duplicateAction: "SKIP", products: parsed.products } } });
    }
  }
  if (!jobs.length) issues.push({ severity: "ERROR", message: "No selected destination has importable rows." });
  return { jobs, issues };
}

// Match the native Sales Tracker unified import payload before hashing a server receipt.
// This preserves the native import plan's ability to recognize the same reviewed data.
export function normalizeSalesImportPayload(params: Record<string, unknown>) {
  const upper = (value: unknown) => String(value ?? "").trim().toUpperCase();
  const normalizeFields = (row: Record<string, unknown>) => ({ ...row, brand: upper(row.brand),
    description: upper(row.description), category: upper(row.category), sub_category: upper(row.sub_category) });
  return {
    ...params,
    ...(Array.isArray(params.p_items) ? { p_items: params.p_items.map(normalizeFields) } : {}),
    ...(Array.isArray(params.p_sales) ? { p_sales: params.p_sales.map((sale: Record<string, unknown>) => ({
      ...sale, customer: upper(sale.customer), ps_name: upper(sale.ps_name),
      lines: (sale.lines as Record<string, unknown>[]).map(normalizeFields),
    })) } : {}),
    ...(params.p_label ? { p_label: upper(params.p_label) } : {}),
  };
}

// Only Sales Tracker jobs belong to its server ledger. Never silently fall back
// to non-receipted writes, and never open a fresh generation automatically.
export async function prepareBatchSalesRecovery(engine: Engine, jobs: BatchJob[],
  rpc: (name: string, params: Record<string, unknown>) => PromiseLike<unknown>) {
  const selected = jobs.filter(job => job.target === "sales");
  if (!selected.length) return new Map<string, SalesJob>();
  if (selected.some(job => !job.sales) || typeof engine.prepareDurableImportJobs !== "function") {
    throw Error("Sales Tracker durable import recovery is unavailable. No import steps started.");
  }
  const recovered = await engine.prepareDurableImportJobs(selected.map(job => job.sales!), rpc, () => false);
  if (!Array.isArray(recovered.jobs) || recovered.jobs.length !== selected.length ||
      recovered.jobs.some((job, index) => job.rpc !== selected[index].sales!.rpc ||
        !job.receipt?.plan || job.receipt.index !== index ||
        job.receipt.plan !== recovered.jobs[0].receipt?.plan)) {
    throw Error("Sales Tracker returned an invalid import recovery plan. No import steps started.");
  }
  return new Map(selected.map((job, index) => [job.key, recovered.jobs[index]]));
}

export function canRecoverBatchJob(job:BatchJob){
  return job.state==="verify" && (job.target==="sales"&&!!job.sales ||
    job.ptg?.functionName==="ptg-products"&&job.ptg.body.action==="master-import-reviewed" || job.ptg?.functionName==="ptg-memos"&&job.ptg.body.action==="import-reviewed");
}

export function reopenReceiptJobs(jobs:BatchJob[]){
  if (!jobs.some(canRecoverBatchJob) || jobs.some(job=>job.state==="verify"&&!canRecoverBatchJob(job)))
    throw Error("Verify non-receipted results in the original importer before continuing.");
  return jobs.map(job=>canRecoverBatchJob(job)?{...job,state:"pending" as const,detail:undefined}:job);
}

export async function runBatch(jobs: BatchJob[], authorize: (job: BatchJob) => Promise<void>,
  write: (job: BatchJob) => Promise<{ state: "saved" | "skipped" | "blocked"; detail?: string; resultCounts?: { added: number; skipped: number } }>, update: (jobs: BatchJob[]) => void) {
  const current = [...jobs];
  for (const [index, job] of current.entries()) {
    if (job.state === "saved" || job.state === "skipped") continue;
    if (job.state === "verify") return;
    try {
      await authorize(job);
    } catch (error) {
      current[index] = { ...job, state: "blocked", detail: error instanceof Error ? error.message : "Access could not be verified." };
      update([...current]);
      return;
    }
    try {
      const result = await write(job);
      current[index] = { ...job, ...result };
      update([...current]);
      if (result.state === "blocked") return;
    } catch (error) {
      current[index] = { ...job, state: "verify", detail: error instanceof Error ? error.message : "Verify this result in the destination." };
      update([...current]);
      return;
    }
  }
}
