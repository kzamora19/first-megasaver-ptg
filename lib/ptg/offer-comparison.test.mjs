import test from "node:test";
import assert from "node:assert/strict";
import { visibleOffersForBarcode, memoEntriesForOffer, visiblePriceTimeline, visibleDailyPriceChanges, collectVisibleOfferPages } from "./offer-comparison.mjs";

test("compare only currently visible same-barcode offer records, without altering queue", () => {
  const regular = Object.freeze({ id: "reg", barcode: "00000123", tag_this: 2500, campaign: null });
  const promo = Object.freeze({ id: "promo", barcode: "00000123", tag_this: 2200, campaign: "7MBDS" });
  const unrelated = Object.freeze({ id: "else", barcode: "00000345", tag_this: 1400 });
  const results = Object.freeze([regular, promo, unrelated]);
  const queued = Object.freeze([promo]);
  const rows = visibleOffersForBarcode(regular, results, queued);
  assert.deepEqual(rows.map(row => row.id), ["reg", "promo"]);
  assert.equal(regular.tag_this, 2500);
  assert.equal(queued.length, 1);
});

test("subdealer records never leak into regular comparison and missing barcodes do not combine products", () => {
  const selected = { id: "selected", barcode: "123", campaign: null };
  const subdealer = { id: "secret", barcode: "123", campaign: "SUBDEALER" };
  const others = [subdealer, { id: "other", barcode: "999" }];
  assert.deepEqual(visibleOffersForBarcode(selected, others).map(row => row.id), ["selected"]);
  assert.deepEqual(visibleOffersForBarcode(selected, others, [], { includeSubdealer: true }).map(row => row.id), ["selected", "secret"]);
  assert.deepEqual(visibleOffersForBarcode({ id: "blank", barcode: "" }, [{ id: "otherblank", barcode: "" }]).map(row => row.id), ["blank"]);
});

test("memo references are deduplicated, without inventing entries or interpreting them as full history", () => {
  const memo = { memo_id: "NOV-2026-012", period: "Nov 1-30, 2026", created_at: "2026-11-01", source_file: "November.pdf" };
  assert.deepEqual(memoEntriesForOffer({ price_memos: [memo, { ...memo }] }), [memo]);
  assert.deepEqual(memoEntriesForOffer({ price_memos: null }), []);
  assert.equal(memoEntriesForOffer({ price_memos: memo }).length, 1);
});

test("R6 timeline separates upcoming and expired offers without selecting prices",()=>{
  const rows=visiblePriceTimeline([
    {id:"later",selling_starts_on:"2026-12-10",selling_ends_on:"2026-12-13",tag_this:1000,early_print_only:true},
    {id:"past",selling_starts_on:"2026-11-28",selling_ends_on:"2026-11-30",tag_this:1100},
    {id:"now",selling_starts_on:"2026-12-01",selling_ends_on:"2026-12-01",tag_this:1200},
    {id:"bad",selling_starts_on:"2026-02-30",selling_ends_on:"2026-03-01",tag_this:0}
  ],"2026-12-01");
  assert.equal(rows.find(r=>r.id==="later").status,"Upcoming");
  assert.equal(rows.find(r=>r.id==="past").status,"Expired");
  assert.equal(rows.find(r=>r.id==="now").status,"Within selling period");
  assert.equal(rows.find(r=>r.id==="bad").status,"Verify dates");
  assert.equal(rows.find(r=>r.id==="bad").price,null);
});

test("R6 daily monitoring deduplicates barcodes and keeps unknown replacements unavailable",()=>{
  const base={barcode:"0001",campaign:"SALE",selling_starts_on:"2026-12-31",selling_ends_on:"2027-01-01",tag_this:1000};
  const rows=[{...base,id:"a"},{...base,id:"a"},{...base,id:"b",barcode:"1",tag_this:1200},
    {...base,id:"early",barcode:"2",early_print_only:true},
    {...base,id:"future",barcode:"3",selling_starts_on:"2027-01-01"},
    {...base,id:"invalid",barcode:"4",selling_starts_on:"2026-02-30"},
    {...base,id:"missing",barcode:"5",tag_this:null},
    {...base,id:"ending-today",barcode:"6",selling_starts_on:"2026-12-30",selling_ends_on:"2026-12-31"},
    {...base,id:"expired",barcode:"7",selling_starts_on:"2026-12-29",selling_ends_on:"2026-12-30"}];
  const r=visibleDailyPriceChanges(rows,"2026-12-31");
  assert.equal(r.tomorrow,"2027-01-01");
  assert.equal(r.newToday.length,1);
  assert.equal(r.newToday[0].offers.length,2);
  assert.deepEqual(r.expiringToday.map(group=>group.barcode),["6"]);
  assert.equal(r.expiringTomorrow.length,1);
  assert.equal(r.conflicts.length,1);
  assert.equal(r.replacements,null);
  assert.equal(visibleDailyPriceChanges(rows,"2026-02-30"),null);
});

const reviewFixture=n=>Array.from({length:n},(_,i)=>({id:"offer-"+i,barcode:"DEMO-"+i}));
const pageReader=rows=>async page=>({ok:true,page,total:rows.length,products:rows.slice((page-1)*5,page*5)});
test("R6 review scans all matching small result sets without changing source rows",async()=>{
 const rows=reviewFixture(7),progress=[];
 const report=await collectVisibleOfferPages(pageReader(rows),{onProgress:p=>progress.push(p.loaded)});
 assert.equal(report.completeSearch,true);assert.equal(report.pages,2);
 assert.deepEqual(report.offers,rows);assert.deepEqual(progress,[5,7]);
 const empty=await collectVisibleOfferPages(pageReader([]));assert.equal(empty.completeSearch,true);assert.equal(empty.total,0);
});
test("R6 review never presents a capped search as complete",async()=>{
 const report=await collectVisibleOfferPages(pageReader(reviewFixture(61)));
 assert.equal(report.pages,10);assert.equal(report.offers.length,50);assert.equal(report.total,61);assert.equal(report.completeSearch,false);
});
test("R6 review rejects changing totals, duplicate IDs, missing pages and cancellation",async()=>{
 const rows=reviewFixture(7),read=pageReader(rows);
 await assert.rejects(()=>collectVisibleOfferPages(async page=>({...await read(page),total:page===2?8:7})),/count changed/);
 await assert.rejects(()=>collectVisibleOfferPages(async page=>({...await read(page),products:page===2?[rows[0],rows[6]]:rows.slice(0,5)})),/Repeated/);
 await assert.rejects(()=>collectVisibleOfferPages(async page=>({...await read(page),products:[]})),/incomplete/);
 await assert.rejects(()=>collectVisibleOfferPages(async page=>({...await read(page),page:page+1})),/verified/);
 const controller=new AbortController();
 await assert.rejects(()=>collectVisibleOfferPages(async page=>{const r=await read(page);controller.abort();return r;},{signal:controller.signal}),/cancelled/);
});
