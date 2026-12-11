import assert from "node:assert/strict";
import test from "node:test";
import { buildBatchPlan, runBatch, sourceDivisions, prepareBatchSalesRecovery, normalizeSalesImportPayload, canRecoverBatchJob, reopenReceiptJobs, batchJournalKey, batchReviewFingerprint, readBatchJournal, beginBatchJournal, finishBatchJournal } from "./batch-import.ts";

const branches = [{ id: "stg", name: "Santiago", code: "STG" }];
const catalog = { barcode: "00000101", brand: "TCL", description: "Fixture TV", category: "TV", sub_category: "LED", srp: 120 };
const preview = { valid: true, catalog: [catalog], issues: [], sales: [], daily: [], inventory: [] };
const engine = {
  createImportJobs: () => [
    { label: "1 catalog product", rpc: "import_unified_products", params: { p_items: [catalog] }, status: "pending" },
    { label: "Replace inventory", rpc: "import_unified_inventory",
      params: { p_branch: "stg", p_reported_at: "2026-11-09T10:00:00+08:00" }, status: "pending" },
  ],
};
const memo = { name: "memo.xlsx", parsed: { memoId: "PMP-001", period: "November 1–30, 2026", memoType: "MEMO_LIST", products: [{}] } };

test("build plan keeps the selected operations, PTG catalog omits price, and inventory scope includes timestamp", () => {
  const plan = buildBatchPlan(engine, preview, ["inventory", "ptg-catalog", "ptg-memos"], [memo], branches, () => "test");
  assert.equal(plan.issues.length, 0);
  assert.deepEqual(plan.jobs.map(job => job.target), ["sales", "ptg", "ptg"]);
  assert.match(plan.jobs[0].scope, /Santiago.*2026-11-09/);
  assert.equal(plan.jobs[1].ptg.body.rows[0].srp, undefined);
  assert.equal(plan.jobs[1].ptg.body.action, "master-import-reviewed");
  assert.equal(plan.jobs[2].ptg.body.duplicateAction, "SKIP");
  assert.equal(plan.jobs[2].ptg.body.action,"import-reviewed");
});

test("duplicate memo or missing selected report blocks the plan", () => {
  const plan = buildBatchPlan(engine, preview, ["daily", "ptg-memos"], [memo, memo], branches, () => "test");
  assert.equal(plan.issues.filter(issue => issue.severity === "ERROR").length, 2);
  assert.deepEqual(sourceDivisions([{ rows: [["divisioncode"], ["STG"], ["stg"], [""]], config: { role: "reference", header: 0 } }]), ["STG"]);
});

test("resume skips confirmed jobs and stops if the response was uncertain", async () => {
  let jobs = buildBatchPlan(engine, preview, ["inventory", "ptg-catalog", "ptg-memos"], [memo], branches, () => "test").jobs;
  const calls = [];
  const update = current => { jobs = current; };
  await runBatch(jobs, async () => {}, async job => {
    calls.push(job.key);
    return job.target === "sales" ? { state: "saved" } : { state: "blocked" };
  }, update);
  assert.deepEqual(jobs.map(job => job.state), ["saved", "blocked", "pending"]);
  await runBatch(jobs, async () => {}, async job => {
    calls.push(job.key);
    throw new Error("Connection lost");
  }, update);
  await runBatch(jobs, async () => {}, async job => { calls.push(job.key); return { state: "saved" }; }, update);
  assert.deepEqual(jobs.map(job => job.state), ["saved", "verify", "pending"]);
  assert.deepEqual(calls, ["sales-0", "ptg-catalog-0", "ptg-catalog-0"]);
});

test("Sales recovery uses a single ordered ledger, excludes Branchline jobs and never requests a fresh generation", async () => {
  const jobs = buildBatchPlan(engine, preview, ["inventory", "ptg-catalog", "ptg-memos"], [memo], branches, () => "test").jobs;
  const seen = [];
  const recovery = await prepareBatchSalesRecovery({
    async prepareDurableImportJobs(sales, rpc, confirmNew) {
      assert.equal(confirmNew(), false);
      assert.equal(sales.length, 1);
      await rpc("branchline_begin_import_plan", { p_steps: sales.length });
      return { jobs: sales.map((job, index) => ({ ...job, receipt: { plan: "plan", index } })) };
    }
  }, jobs, async (name, params) => { seen.push([name, params]); });
  assert.deepEqual(seen, [["branchline_begin_import_plan", { p_steps: 1 }]]);
  assert.equal(recovery.get("sales-0").receipt.index, 0);
  assert.equal(recovery.size, 1);
  await assert.rejects(prepareBatchSalesRecovery({}, jobs, async () => assert.fail("must not write")), /unavailable/);
  await assert.rejects(prepareBatchSalesRecovery({prepareDurableImportJobs: async () => ({ jobs: [] })}, jobs, async () => {}), /invalid/);
});

test("receipt payload matches native unified writer without changing original rows or historical numbers", () => {
  const params = { p_label: " memo ", p_items: [{ ...catalog, description: " Fixture TV ", srp: 0 }],
    p_sales: [{ customer: " a ", ps_name: " b ", lines: [{ description: " tv ", price: 123, quantity: 2 }] }] };
  const result = normalizeSalesImportPayload(params);
  assert.equal(result.p_label, "MEMO");
  assert.equal(result.p_items[0].description, "FIXTURE TV");
  assert.equal(result.p_items[0].srp, 0);
  assert.equal(result.p_sales[0].customer, "A");
  assert.equal(result.p_sales[0].lines[0].price, 123);
  assert.equal(result.p_sales[0].lines[0].quantity, 2);
  assert.equal(params.p_items[0].description, " Fixture TV ");
});

test("central inventory jobs share the Sales Tracker receipt ledger and bypass the obsolete mapping route",()=>{
 const central={reportedAt:"2026-11-02T08:00:00+08:00",referenceLocations:[{name:"WAREHOUSE",complete:true,items:[]}],
  skippedBranches:[{name:"Tuguegarao",reason:"No serial coverage"}],excluded:[],excludedSerials:[],confirmedContinuations:1};
 const safeEngine={...engine,createCentralInventoryJobs:()=>[
  {rpc:"branchline_add_inventory_catalog",label:"Catalog",params:{p_items:[]},status:"pending"},
  {rpc:"import_unified_inventory",label:"Stock",params:{p_branch:"stg",p_items:[]},status:"pending"},
  {rpc:"import_ptg_location_quantities",label:"References",params:{p_locations:[]},status:"pending"}]};
 const plan=buildBatchPlan(safeEngine,undefined,["inventory","inventory-catalog","ptg-quantities"],[],branches,()=> "fixture",central);
 assert.deepEqual(plan.jobs.map(j=>j.sales.rpc),["branchline_add_inventory_catalog","import_unified_inventory","import_ptg_location_quantities"]);
 assert.ok(plan.jobs.every(j=>j.target==="sales"&&j.key.startsWith("inventory-v2-")));
 assert.ok(plan.issues.some(i=>i.severity==="WARNING"&&i.message.includes("Tuguegarao")));
});

test("explicit recovery only reopens uncertain jobs with server-backed receipts",()=>{
 const jobs=buildBatchPlan(engine,preview,["inventory","ptg-catalog","ptg-memos"],[memo],branches,()=> "qa").jobs;
 jobs[0].state="saved";
 jobs[1].state="verify";
 assert.equal(canRecoverBatchJob(jobs[1]),true);
 const recovered=reopenReceiptJobs(jobs);
 assert.deepEqual(recovered.map(j=>j.state),["saved","pending","pending"]);
 assert.equal(jobs[1].state,"verify");
 jobs[2].state="verify";
 assert.equal(canRecoverBatchJob(jobs[2]),true);
 assert.deepEqual(reopenReceiptJobs(jobs).map(j=>j.state),["saved","pending","pending"]);
 jobs[2].ptg.body.action="import";
 assert.equal(canRecoverBatchJob(jobs[2]),false);
 assert.throws(()=>reopenReceiptJobs(jobs),/non-receipted/);
});
test("reviewed Branchline catalog is published in bounded 25-row parts with source provenance",()=>{
 const rows=Array.from({length:61},(_,i)=>({...catalog,barcode:String(i+1).padStart(8,"0")}));
 const plan=buildBatchPlan(engine,{...preview,catalog:rows},["ptg-catalog"],[],branches,()=> "qa",undefined,["original.xlsx"]);
 assert.deepEqual(plan.jobs.map(j=>j.ptg.body.rows.length),[25,25,11]);
 assert.ok(plan.jobs.every(j=>j.ptg.body.action==="master-import-reviewed"));
 assert.deepEqual(plan.jobs.map(j=>j.ptg.body.sourceFile),["original.xlsx · part 1 of 3","original.xlsx · part 2 of 3","original.xlsx · part 3 of 3"]);
});

test("regular and kiosk source memos with the same printed number remain separate and ordered",()=>{
 const regular={...memo,name:"regular.xlsx"},kiosk={name:"kiosk.xlsx",parsed:{...memo.parsed,memoType:"KIOSK_MEMO_LIST"}};
 const plan=buildBatchPlan(engine,undefined,["ptg-memos"],[kiosk,regular],branches,()=> "qa");
 assert.equal(plan.issues.length,0);
 assert.deepEqual(plan.jobs.map(j=>j.ptg.body.memoType),["MEMO_LIST","KIOSK_MEMO_LIST"]);
 assert.deepEqual(plan.jobs.map(j=>j.ptg.body.memoId),[memo.parsed.memoId,memo.parsed.memoId]);
});

test("workbook reload guard stores only a hash and step count, accepts identical reviewed requests and rejects changed inputs",async()=>{
 const make=(id)=>[{key:"sales-0",target:"sales",state:"pending",sales:{rpc:"import_unified_sales_history",params:{p_batch:id,p_sales:[{customer:"QA CUSTOMER",ps_name:"QA",lines:[{barcode:"00000001",description:"Test",quantity:1}]}]}}}];
 const scope={userId:"qa",branches:[{id:"stg"}]};
 const first=make("random-one"),again=make("random-two");
 const fp=await batchReviewFingerprint(first,scope);
 assert.equal(fp,await batchReviewFingerprint(again,scope));
 assert.notEqual(fp,await batchReviewFingerprint(again,{...scope,userId:"different"}));
 const storageMap=new Map();
 const storage={getItem:key=>storageMap.get(key)??null,setItem:(key,value)=>storageMap.set(key,value),removeItem:key=>storageMap.delete(key)};
 const key=await batchJournalKey("qa-session");
 beginBatchJournal(storage,key,fp,1);
 assert.deepEqual(Object.keys(readBatchJournal(storage,key)).sort(),["fingerprint","steps","version"]);
 assert.ok(!JSON.stringify([...storageMap]).includes("QA CUSTOMER"));
 assert.ok(!key.includes("qa-session"));
 assert.equal(finishBatchJournal(storage,key,fp,first),false);
 beginBatchJournal(storage,key,await batchReviewFingerprint(again,scope),1);
 assert.throws(()=>beginBatchJournal(storage,key,"a".repeat(64),1),/earlier workbook import/);
 assert.equal(finishBatchJournal(storage,key,fp,[{...again[0],state:"saved"}]),true);
 assert.equal(readBatchJournal(storage,key),undefined);
});
test("reload marker treats a changed quantity as a new plan, not as a recovered receipt",async()=>{
 const a=buildBatchPlan(engine,preview,["catalog","ptg-memos"],[memo],branches,()=> "qa").jobs;
 const b=structuredClone(a);
 b[0].sales.params.p_items[0].srp=999;
 assert.notEqual(await batchReviewFingerprint(a,branches),await batchReviewFingerprint(b,branches));
});

test("same-type workbook revisions with conflicting covered periods block central publication",()=>{
 const second={...memo,name:"revision.xlsx",parsed:{...memo.parsed,period:"December 1–31, 2026"}};
 const plan=buildBatchPlan(engine,undefined,["ptg-memos"],[memo,second],branches,()=> "qa");
 assert.ok(plan.issues.some(i=>i.severity==="ERROR"&&i.message.includes("same printed memo number and format")));
});

test("classification-only jobs use bounded fill-only receipts after inventory additions, with no price or stock mutation",()=>{
 const evidence={rows:Array.from({length:201},(_,i)=>({barcode:String(i+1).padStart(8,"0"),brand:"QA",category:"TV",sub_category:"LED",evidence:"original.xlsx"})),issues:[]};
 const plan=buildBatchPlan(engine,undefined,["classification-fill"],[],branches,()=> "qa",undefined,["original.xlsx"],evidence);
 assert.equal(plan.issues.length,0);assert.deepEqual(plan.jobs.map(j=>j.sales.params.p_items.length),[200,1]);
 assert.ok(plan.jobs.every(j=>j.sales.rpc==="branchline_fill_missing_classifications"&&j.target==="sales"));
 assert.ok(plan.jobs.every(j=>j.sales.params.p_items.every(row=>!Object.hasOwn(row,"srp"))));
});
