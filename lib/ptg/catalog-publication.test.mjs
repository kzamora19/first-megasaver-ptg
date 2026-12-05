import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { initialPublication, journalRecord, planCatalogParts, publishCatalogParts, reconcileUncertainParts,
  restorePublication, sourceLabel, summarizePublication } from "./catalog-publication.mjs";

const rows = Array.from({ length: 60 }, (_, i) => ({ barcode: String(10000000 + i), description: "Synthetic " + i, brand: "Demo", category: "TV", sub_category: "LED" }));
const plan = (destinations = ["ptg", "sales"], actor = "admin|sales-user") =>
  planCatalogParts({ sourceNames: ["catalog.xlsx"], rows, destinations, actor }, webcrypto);

// Receipt-keyed fake destinations: a replay of the same part returns the original receipt.
function destinations({ lose = new Set(), deny = new Set() } = {}) {
  const receipts = { sales: new Map(), ptg: new Map() }, writes = { sales: 0, ptg: 0 }, calls = [];
  return {
    receipts, writes, calls,
    authorize: async (destination, part) => { if (deny.has(destination)) throw Error(destination + " admin session expired"); calls.push(["auth", destination, part.index]); },
    send: async (destination, part) => {
      calls.push(["send", destination, part.index]);
      const key = part.source + "|" + part.digest;
      let recovered = true;
      if (!receipts[destination].has(key)) { receipts[destination].set(key, "r-" + destination + "-" + part.index); writes[destination] += part.rows.length; recovered = false; }
      if (lose.delete(destination + ":" + part.index)) throw Error("Response lost");
      return { state: "saved", detail: (recovered ? "Recovered " : "Committed ") + receipts[destination].get(key) };
    },
  };
}

test("parts stay within the PTG receipt limit and keep deterministic labels", async () => {
  const p = await plan();
  assert.deepEqual(p.parts.map(part => part.rows.length), [25, 25, 10]);
  assert.deepEqual(p.destinations, ["sales", "ptg"]);
  assert.equal(p.parts[1].source, "catalog.xlsx · part 2 of 3");
  assert.equal((await plan()).id, p.id);
  assert.notEqual((await plan(["ptg", "sales"], "other|user")).id, p.id);
  assert.equal(sourceLabel(["a.xlsx", "b.xlsx"], 0, 1), "Data Desk · 2 reviewed workbooks");
  assert.ok(sourceLabel(["x".repeat(400)], 9, 12).length <= 240);
  await assert.rejects(planCatalogParts({ sourceNames: ["a"], rows, destinations: ["sales", "sales"], actor: "a" }, webcrypto), /Choose/);
});

test("publishes every part to both destinations once and replays without duplicate writes", async () => {
  const p = await plan(), d = destinations();
  let state = await publishCatalogParts(p, initialPublication(p), { ...d, update() {} });
  assert.equal(summarizePublication(p, state).next, "done");
  assert.deepEqual(d.writes, { sales: 60, ptg: 60 });
  state = await publishCatalogParts(p, initialPublication(p), { ...d, update() {} });
  assert.deepEqual(d.writes, { sales: 60, ptg: 60 });
  assert.ok(state.parts.every(part => /^Recovered/.test(part.ptg.detail)));
});

test("every send is preceded by a fresh authorization and a denied destination stops", async () => {
  const p = await plan(), d = destinations({ deny: new Set(["sales"]) });
  const state = await publishCatalogParts(p, initialPublication(p), { ...d, update() {} });
  for (const [i, call] of d.calls.entries()) if (call[0] === "send") assert.deepEqual(d.calls[i - 1], ["auth", call[1], call[2]]);
  assert.equal(d.writes.sales, 0);
  assert.equal(d.writes.ptg, 60);
  const summary = summarizePublication(p, state);
  assert.equal(summary.counts.sales.blocked, 1);
  assert.equal(summary.counts.sales.pending, 2);
  assert.equal(summary.oneSided.length, 3);
  assert.deepEqual(summary.oneSided[0], { part: 1, saved: ["ptg"], missing: ["sales"] });
  assert.equal(summary.next, "resume");
});

test("one-sided success is reconciled by resuming only the missing destination", async () => {
  const p = await plan(), denied = destinations({ deny: new Set(["sales"]) });
  let state = await publishCatalogParts(p, initialPublication(p), { ...denied, update() {} });
  const ok = destinations();
  ok.receipts.ptg = denied.receipts.ptg;
  state = await publishCatalogParts(p, state, { ...ok, update() {} });
  assert.deepEqual(ok.calls.filter(c => c[0] === "send").map(c => c[1]), ["sales", "sales", "sales"]);
  assert.equal(summarizePublication(p, state).complete, true);
});

test("a lost response halts all further writes until same-input reconciliation", async () => {
  const p = await plan(), d = destinations({ lose: new Set(["ptg:1"]) });
  let state = await publishCatalogParts(p, initialPublication(p), { ...d, update() {} });
  assert.deepEqual(summarizePublication(p, state).uncertain, [{ part: 2, destination: "ptg" }]);
  assert.equal(state.parts[2].sales.state, "pending");
  const before = d.calls.length;
  state = await publishCatalogParts(p, state, { ...d, update() {} });
  assert.equal(d.calls.length, before, "resume must not write while a part is uncertain");
  state = await reconcileUncertainParts(p, state, { ...d, update() {} });
  assert.match(state.parts[1].ptg.detail, /^Recovered/);
  state = await publishCatalogParts(p, state, { ...d, update() {} });
  assert.equal(summarizePublication(p, state).complete, true);
  assert.deepEqual(d.writes, { sales: 60, ptg: 60 });
});

test("an interrupted import resumes from a row-free journal after reopening the same review", async () => {
  const p = await plan(), d = destinations();
  let saved = "", sends = 0;
  const interrupt = { ...d, send: async (destination, part) => { if (++sends === 4) throw Error("Browser closed"); return d.send(destination, part); },
    update: state => { saved = journalRecord(p, state); } };
  await publishCatalogParts(p, initialPublication(p), interrupt);
  assert.doesNotMatch(saved, /Synthetic|10000000/);
  const reopened = await plan();
  let state = restorePublication(reopened, saved);
  assert.equal(summarizePublication(reopened, state).next, "reconcile");
  state = await reconcileUncertainParts(reopened, state, { ...d, update() {} });
  state = await publishCatalogParts(reopened, state, { ...d, update() {} });
  assert.equal(summarizePublication(reopened, state).complete, true);
  assert.deepEqual(d.writes, { sales: 60, ptg: 60 });
  const changed = await planCatalogParts({ sourceNames: ["catalog.xlsx"], rows: rows.slice(1), destinations: ["sales", "ptg"], actor: "admin|sales-user" }, webcrypto);
  assert.deepEqual(restorePublication(changed, saved), initialPublication(changed));
  assert.deepEqual(restorePublication(reopened, "{not json"), initialPublication(reopened));
});

test("a restored blocked destination is retried after re-authorization", async () => {
  const p = await plan(), d = destinations({ deny: new Set(["sales"]) });
  let saved = "";
  await publishCatalogParts(p, initialPublication(p), { ...d, update: s => { saved = journalRecord(p, s); } });
  const state = restorePublication(p, saved);
  assert.equal(state.parts[0].sales.state, "pending");
  assert.equal(state.parts[0].ptg.state, "saved");
});
