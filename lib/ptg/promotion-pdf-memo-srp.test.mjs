import test from "node:test";
import assert from "node:assert/strict";
import { matchPromotionComponents } from "./promotion-pdf-matching.mjs";
const product={barcode:"00012345",brand:"SAMSUNG",model_description:"SAMSUNG TV ABC123",srp:null};
const row={barcode:"00012345",description:"ABC123",brand:"SAMSUNG",sourceColumns:{},memoSrp:10000,tagPrice:8000,warnings:[]};
const ready=(offer=row,catalog=[product],enabled=true)=>matchPromotionComponents([offer],catalog,enabled)[0].ready;
test("single exact barcode fallback requires server capability",()=>{assert.equal(ready(row,[product],false),false);assert.equal(ready(),true);assert.equal(ready(row,[{...product,srp:0}]),true);});
test("fallback retains valid standard SRP and rejects unknown or ambiguous barcodes",()=>{assert.equal(ready(row,[{...product,srp:12000}],false),true);assert.equal(ready({...row,barcode:"00012346"}),false);assert.equal(ready(row,[product,{...product}]),false);});
test("fallback never guesses invalid or missing SRP and rejects bundle terms",()=>{assert.equal(ready({...row,memoSrp:null}),false);assert.equal(ready({...row,warnings:["ambiguous"]}),false);assert.equal(ready(row,[{...product,srp:-1}]),false);assert.equal(ready({...row,description:"BUNDLE ABC123 + DEF456"}),false);});

test("verified Fujidenzo source alias preserves printed identity and prior stock mapping",()=>{
 const offer={barcode:"00024998",brand:"FUJIDENZO",description:"HIS103AG",category:"AIRCON",remarks:"UNIT ONLY / FREE CAMEL FLAT IRON CFI-1010",memoSrp:24998,tagPrice:18547,sourceColumns:{},warnings:[]};
 const indoor={barcode:"00055294",brand:"FUJIDENZO",model_description:"FUJIDENZO AIRCON SPLIT TYPE HIS103AG IN 1HP INVERTER",srp:24998};
 const outdoor={barcode:"00055295",brand:"FUJIDENZO",model_description:"FUJIDENZO AIRCON SPLIT TYPE HIS103AG IN 1HP INVERTER OUTDOOR",srp:0};
 const catalog=[indoor,outdoor];
 const rows=matchPromotionComponents([offer,{...offer,tagPrice:25332,remarks:"FREE FIRST 10FT INSTALLATION / FREE CAMEL FLAT IRON CFI-1010"}],catalog,true);
 assert.ok(rows.every(r=>r.ready&&r.code==="00024998"&&r.components[0].barcode==="00055294"));
 assert.equal(ready({...offer,memoSrp:20000},catalog),false);
 assert.equal(ready(offer,[{...indoor,srp:23000},outdoor]),false);
 assert.equal(ready(offer,[indoor,indoor,outdoor]),false);
});
