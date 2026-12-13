import test from "node:test";
import assert from "node:assert/strict";
import {planCatalogSync,codeKey} from "./catalog-auto-sync.mjs";
const base={barcode:"00065729",brand:"Unclassified",category:null,sub_category:null};
const product={...base,id:"s1",branch_id:"a",model_description:"LG PARTY SPEAKER XBOOM POWER5000"};
const master={...base,id:"p1",description:product.model_description,brand:""};
const memo={barcode:"65729",brand:"LG",category:"SPEAKER",model:"POWER5000"};
const taxonomy=["00000001","00000002","00000003"].map(barcode=>({barcode,category:"AUDIO",sub_category:"SPEAKER"}));
const run=(overrides={})=>planCatalogSync({products:[product,{...product,id:"s2",branch_id:"b"}],masters:[master],memos:[memo],taxonomy,selectedCodes:["65729"],...overrides});
test("exact barcode and model, established taxonomy, all branch records and master",()=>{
 const p=run();assert.equal(codeKey("65729"),"00065729");
 assert.equal(p.sales.length,2);assert.equal(p.ptg.length,1);assert.equal(p.issues.length,0);
 assert.deepEqual(p.sales[0].changes,{brand:"LG",category:"AUDIO",sub_category:"SPEAKER"});
 assert.deepEqual(Object.keys(p.sales[0].changes).sort(),["brand","category","sub_category"]);
});
test("preserve confirmed values and only fill missing fields",()=>{
 const p=run({products:[{...product,brand:"LG",category:"Audio"}]});
 assert.deepEqual(p.sales[0].changes,{sub_category:"SPEAKER"});
 const complete={...product,brand:"LG",category:"AUDIO",sub_category:"SPEAKER"};
 assert.equal(run({products:[complete],masters:[]}).sales.length,0);
});
test("ambiguous brand, category, identity and weak evidence stay in review",()=>{
 for(const x of [
  {memos:[memo,{...memo,brand:"SAMSUNG"}]},
  {memos:[{...memo,model:"WRONG999"}]},
  {products:[product,{...product,id:"d"}]},
  {masters:[{...master,description:"WRONG PRODUCT"}]},
  {taxonomy:taxonomy.slice(0,2)},
  {memos:[]},
  {products:[{...product,brand:"SAMSUNG"}]},
  {memos:[{...memo,category:"BUNDLE"}]}
 ]){const p=run(x);assert.equal(p.sales.length,0);assert.equal(p.ptg.length,0);assert.equal(p.issues.length,1);}
});
test("PTG-only or Sales-only verified products use the same planner",()=>{
 assert.equal(run({products:[]}).ptg.length,1);
 assert.equal(run({masters:[]}).sales.length,2);
 assert.equal(run({selectedCodes:["99999999"]}).sales.length,0);
});
