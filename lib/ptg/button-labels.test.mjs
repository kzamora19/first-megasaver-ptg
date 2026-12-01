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
