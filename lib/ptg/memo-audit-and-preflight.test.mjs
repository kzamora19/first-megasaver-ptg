import {readFileSync as readTypedHistory} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = new URL("../../", import.meta.url);
const edge = readFileSync(new URL("supabase/functions/ptg-memos/index.ts",root),"utf8");
const page = readFileSync(new URL("app/price-memos/import/page.tsx",root),"utf8");
const ui = readFileSync(new URL("app/price-memos/import/memo-import-history.tsx",root),"utf8");
const search = readFileSync(new URL("app/products/product-search.tsx",root),"utf8");

test("memo audit can be requested only by System Admin after session validation", () => {
  const action = edge.indexOf('requestedAction === "history"');
  const role = edge.indexOf('if (session.role !== "SYSTEM_ADMIN")', action);
  const session = edge.indexOf("const session = await getSession(request)");
  assert.ok(action > session && role > action);
  assert.match(edge, /return respond\(origin, fail\("System Admin access required\."\), 403\)/);
  assert.match(edge, /\.eq\("event_category", "PRICE_MEMO"\)/);
  assert.match(edge, /\.eq\("outcome", "SUCCESS"\)/);
  assert.match(edge, /\.range\(rawOffset, rawOffset \+ pageSize\)/);
  assert.match(edge, /rawOffset > 50000/);
  assert.match(edge, /return respond\(origin, fail\("Unsupported memo operation\."\), 400\)/);
});

test("audit response is curated and omits raw metadata and internal identity IDs", () => {
  const start = edge.indexOf('if (requestedAction === "history")');
  const end = edge.indexOf('if (requestedAction !== "import")',start);
  const view = edge.slice(start,end);
  assert.match(view,/actor_user_id/);
  assert.match(view,/display_name/);
  assert.match(view,/importedBy: clean\(/);
  assert.match(view,/sourceFile: clean\(/);
  assert.ok(!view.includes("events: found"));
  assert.ok(!view.includes("...event"));
  assert.ok(!view.includes("metadata: meta"));
  assert.match(view,/hasMore:/);
});

test("history is not present in branch-admin UI, and price import remains independent", () => {
  assert.match(page, /session\.role === "SYSTEM_ADMIN" && <div className="admin-layout"><MemoImportHistory/);
  assert.match(ui, /action: "history"/);
  assert.match(ui, /Memo Import History/);
  assert.match(ui, /not a complete historical price list/);
  assert.match(ui, /disabled=\{busy \|\| offset === 0\}/);
  assert.match(ui, /disabled=\{busy \|\| !hasMore\}/);
  assert.match(ui, /sourceFile/);
});

test("print preflight is advisory and cannot change the source tag layout", () => {
  assert.match(search, /reviewPrintQueue\(printQueue, format, \{ airconPages: airconPages\.length \}\)/);
  assert.match(search,/aria-label="Print preflight summary"/);
  assert.match(search,/These are advisory checks/);
  const button = search.indexOf('onClick={printTags}');
  assert.ok(button > 0);
  const print = search.slice(search.indexOf('function printTags()'),search.indexOf('function airconBrandArtwork(',search.indexOf('function printTags()')));
  assert.ok(!print.includes("printReview"));
  assert.ok(search.includes("@page{size:letter"));
});

import { subdealerImportFailure } from "../../supabase/functions/ptg-memos/subdealer-import-failure.mjs";

test("subdealer diagnostics expose known business conflicts but never arbitrary backend detail", () => {
  const cases = [
    ["Invalid subdealer memo import input", /Invalid subdealer memo/],
    ["Subdealer memo needs readable start/end dates", /effective start and end/],
    ["Duplicate barcode in subdealer memo", /Duplicate barcode/],
    ["A subdealer product barcode is blank", /barcode is missing/],
    ["Use a distinct subdealer memo ID for a different effective start date", /conflicts with another effective period/],
    ["A higher or equal numeric subdealer memo ID already supplies this barcode; older or ambiguous memo cannot replace it", /higher or equal memo sequence/],
    ["Partial replacement of the same memo would discard unaffected products", /remove products/],
  ];
  for (const [message, expected] of cases) {
    const result = subdealerImportFailure({ code: "P0001", message });
    assert.equal(result.status, 409);
    assert.match(result.message, expected);
  }
  for (const code of ["P0001", "23505", "08006", undefined]) {
    const result = subdealerImportFailure({ code, message: "private database detail" });
    assert.equal(result.status, 503);
    assert.match(result.message, /Check memo history/);
    assert.ok(!result.message.includes("private database detail"));
  }
  assert.equal(subdealerImportFailure({ code: "42501" }).status, 403);
  assert.match(subdealerImportFailure({ code: "57014" }).message, /canceled/);
  assert.match(subdealerImportFailure({ code: "PGRST202" }).message, /not available/);
  assert.match(edge, /if \(isSubdealer && error\) \{\s+const diagnostic = subdealerImportFailure\(error\)/);
});

// Exact printed-number history remains searchable while the revision link uses the stored record key.
test("typed and date-scoped memo history uses exact storage identity for revisions",()=>{
 const history=readTypedHistory(new URL("../../app/price-memos/import/memo-import-history.tsx",import.meta.url),"utf8");
 assert.match(history,/event\.storedMemoId \|\| event\.memoId/);
});
