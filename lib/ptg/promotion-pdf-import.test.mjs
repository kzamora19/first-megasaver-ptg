import test from "node:test";
import assert from "node:assert/strict";
import { planPromotionPdfImport } from "./promotion-pdf-import.ts";
const branch={id:"branch-a",name:"Test branch",code:"A"};
const offer=(overrides={})=>({id:"1",fileDigest:"test-digest",barcode:"00012345",description:"TEST-A",brand:"TEST",category:"WASHER",model:"TEST-A",remarks:"",sourceName:"fixture.pdf",sourcePage:1,sourceExcerpt:"fixture source",sourceColumns:{barcode:"00012345"},memoSrp:15000,cashPayment:12345.67,tagPrice:13000,installments:[{months:6,amount:13100,basis:"total"}],warnings:[],validFrom:"2026-12-10",validTo:"2026-12-13",...overrides});
const catalog=[{branch_id:branch.id,barcode:"12345",brand:"TEST",model_description:"TEST-A",srp:15000}];
const selection={sales:true,ptg:true,start:"",end:""};
test("valid rows plan for both destinations without changing cash, tag, barcode or dates",async()=>{
  const result=await planPromotionPdfImport([offer()],selection,[branch],catalog,["TEST"]);
  assert.equal(result.exceptions.length,0);
  assert.equal(result.jobs.length,2);
  const ptg=result.jobs.find(x=>x.ptg).ptg.body.products[0];
  assert.equal(ptg.barcode,"00012345");
  assert.equal(ptg.cash_payment,12345.67);
  assert.equal(ptg.tag_this,13000);
  assert.equal(ptg.months_6,13100);
  const sales=result.jobs.find(x=>x.sales).sales.params.p_offers[0];
  assert.equal(sales.p_tag_price,13000);
  assert.equal(sales.p_valid_from,"2026-12-10");
  assert.equal(sales.p_valid_to,"2026-12-13");
});
test("invalid dates, invalid prices and cash-only rows cannot become a tagged price",async()=>{
  for(const bad of [{validFrom:"2026-02-30"},{validFrom:""},{validTo:"2026-12-01"},{tagPrice:null},{tagPrice:0},{cashPayment:-1},{tagPrice:1.005}]){
    const result=await planPromotionPdfImport([offer(bad)],selection,[branch],catalog,["TEST"]);
    assert.equal(result.jobs.length,0,JSON.stringify(bad));
    assert.equal(result.exceptions.length,2);
  }
});
test("unmatched Sales Tracker offers do not block verified PTG rows",async()=>{
  const result=await planPromotionPdfImport([offer()],selection,[branch],[],["TEST"]);
  assert.equal(result.jobs.length,1);
  assert.ok(result.jobs[0].ptg);
  assert.match(result.exceptions[0].reason,/matching inventory/);
});
test("different offers remain distinct and a previously saved exact Sales Tracker row is skipped",async()=>{
  const other=offer({id:"2",sourceExcerpt:"second price",tagPrice:12900});
  const saved=[{branch_id:branch.id,barcode:"12345",source_name:"fixture.pdf",source_page:1,source_excerpt:"fixture source",valid_from:"2026-12-10",valid_to:"2026-12-13",memo_srp:15000,tag_price:13000,description:"TEST-A",price_conflict:false,components:[{id:"component-1",barcode:"00012345",quantity:1,free:false}]}];
  const result=await planPromotionPdfImport([offer(),other],selection,[branch],catalog,["TEST"],saved);
  assert.equal(result.jobs.find(x=>x.ptg).ptg.body.products.length,2);
  assert.equal(result.jobs.find(x=>x.sales).sales.params.p_offers.length,1);
  assert.equal(result.alreadySaved,1);
});

test("named campaign and per-file overrides propagate without mixing source memo batches",async()=>{
  const other=offer({id:"2",fileDigest:"other-digest",sourceName:"second.pdf",sourceExcerpt:"second source",printedMemoNumber:"MKGT-69"});
  const result=await planPromotionPdfImport([offer(),other],{...selection,campaign:" Payday Sale ",campaignOverrides:{"other-digest":"SPECIAL SALE"}},[branch],catalog,["TEST"]);
  assert.equal(result.jobs.length,4);
  assert.equal(result.jobs.filter(x=>x.sales).length,2);
  assert.deepEqual(result.jobs.filter(x=>x.sales).map(x=>x.sales.params.p_campaign),["PAYDAY SALE","SPECIAL SALE"]);
  assert.equal(result.jobs.find(x=>x.promotion.fileDigest==="other-digest"&&x.ptg).ptg.body.campaign,"SPECIAL SALE");
  assert.equal(result.jobs.find(x=>x.promotion.fileDigest==="other-digest"&&x.ptg).ptg.body.printedMemoNumber,"MKGT-69");
});


test("large promotion imports use bounded branch batches without losing distinct offers",async()=>{
  const offers=Array.from({length:61},(_,i)=>offer({id:String(i+1),sourceExcerpt:"fixture offer "+i,tagPrice:13000+i}));
  const result=await planPromotionPdfImport(offers,selection,[branch],catalog,["TEST"]);
  assert.equal(result.exceptions.length,0);
  const salesJobs=result.jobs.filter(x=>x.sales);
  assert.deepEqual(salesJobs.map(x=>x.sales.params.p_offers.length),[25,25,11]);
  assert.equal(new Set(salesJobs.flatMap(x=>x.sales.params.p_offers.map(r=>r.p_source_excerpt))).size,61);
  assert.equal(result.jobs.find(x=>x.ptg).ptg.body.products.length,61);
});
