import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../app/products/product-search.tsx", import.meta.url), "utf8");

test("the two approved PTG labels remain SAVE and Print", () => {
  const save = source.match(/className="save-pdf"[^>]*onClick=\{\(\) => void saveTagsPdf\(\)\}[^>]*>\{savingPdf \? "Saving PDF…" : "▣ SAVE"\}<\/button>/g) || [];
  const print = source.match(/className="print-tags"[^>]*>\s*▣ Print<\/button>/g) || [];
  assert.equal(save.length, 1, "SAVE must download a PDF, keep its short label, and show progress while saving");
  assert.equal(print.length, 1, "Print must appear on the existing Print button");
  assert.doesNotMatch(source, />\s*▣ SAVE AS PDF<\/button>/);
  assert.doesNotMatch(source, />\s*▣ Print Price Tags<\/button>/);
});

test("PTG search uses explicit idle, loading and retry labels", () => {
  assert.doesNotMatch(source, /SEARCH AGAIN/);
  assert.match(source, /disabled=\{submittingSearch\} aria-busy=\{submittingSearch\}/);
  assert.match(source, /submittingSearch \? "SEARCHING…" : searchFailed && matchesCurrentSearch \? "RETRY" : "SEARCH"/);
  assert.match(source, /onSubmit=\{submitSearch\}/);
});

test("PTG clears stale results and avoids duplicate in-flight searches", () => {
  assert.match(source, /if \(pendingSearchKey\.current === key && searchAbort\.current && !searchAbort\.current\.signal\.aborted\) return;/);
  assert.match(source, /setResults\(\[\]\);\s*setTotal\(0\);\s*setMessage\(""\);\s*setLoading\(true\);\s*try/);
  assert.match(source, /if \(controller\.signal\.aborted \|\| request !== searchRequest\.current\) return;/);
  assert.match(source, /Search failed\. Please retry\./);
  assert.match(source, /No matching products found\./);
  const search = source.slice(source.indexOf("const loadProducts ="), source.indexOf("const detailBarcode"));
  assert.doesNotMatch(search, /setQueue\(/);
});

test("PTG hides the entire empty queue and uses ten search rows until products are queued", () => {
  assert.match(source, /const hasQueuedProducts = queue\.length > 0;/);
  assert.match(source, /const searchSize = hasQueuedProducts \? 5 : 10;/);
  assert.match(source, /\{hasQueuedProducts && <section className="legacy-queue-panel ptg-print-hide">/);
  assert.match(source, /<BlankRows used=\{Math\.max\(1, results\.length\)\} columns=\{inventoryEnabled \? 8 : 7\} capacity=\{searchSize\}/);
  assert.match(source, /Math\.ceil\(total \/ searchSize\)/);
  assert.match(source, /\(page - 1\) \* searchSize \+ 1/);
  assert.match(source, /Math\.min\(page \* searchSize, total\)/);
  assert.match(source, /queue\.slice\(\(visibleQueuePage - 1\) \* pageSize/);
  assert.match(source, /legacy-empty-queue-workflow\{grid-template-areas:"search print" "results results"\}/);
  assert.match(source, /legacy-empty-queue-workflow\{grid-template-areas:"search" "results" "print"\}/);
});

test("adaptive search joins five-row API pages without altering permissions or review pagination", () => {
  assert.match(source, /const firstBackendPage = \(requestedPage - 1\) \* \(size \/ pageSize\) \+ 1;/);
  assert.match(source, /if \(size === 10 && firstBackendPage \* pageSize < first\.total\)/);
  assert.match(source, /await fetchPage\(firstBackendPage \+ 1\)/);
  assert.match(source, /second\.total !== first\.total/);
  assert.match(source, /new Set\(products\.map\(item => item\.id\)\)\.size !== products\.length/);
  assert.match(source, /in_stock: onlyStock, regular_only: filter === "regular"/);
  assert.match(source, /matches\.slice\(\(page-1\)\*5,page\*5\)/);
  assert.match(source, /const nextPage = Math\.floor\(\(previous\.page - 1\) \* previous\.size \/ searchSize\) \+ 1;/);
  assert.match(source, /loadProducts\(previous\.query, nextPage, previous\.onlyStock, previous\.filter, previous\.campaign, previous\.subdealer, searchSize\)/);
});

test("available quantity uses the existing authorized branch-stock dialog with bounded visible-page reads", () => {
  assert.match(source, /new Set\(results\.map\(product => product\.barcode\)/);
  assert.match(source, /Math\.min\(3, barcodes\.length\)/);
  assert.match(source, /action: "inventory", barcode \}, controller\.signal/);
  assert.match(source, /previous\.rows === results/);
  assert.match(source, /onClick=\{\(\) => openSearchStock\(product\)\}/);
  assert.match(source, /function openSearchStock\(product: Product\) \{[\s\S]*?setShowBranchStock\(true\);[\s\S]*?setDetailProduct\(product\);/);
  assert.match(source, /if \(!inventoryEnabled \|\| !detailBarcode\) return;/);
  assert.match(source, /quantity >= 0/);
  assert.match(source, /Inventory unavailable/);
  assert.match(source, /inventoryEnabled && <th className="ptg-available-qty">Available Qty<\/th>/);
});
