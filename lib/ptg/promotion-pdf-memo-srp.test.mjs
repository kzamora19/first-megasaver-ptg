import test from "node:test";
import assert from "node:assert/strict";
import { matchPromotionComponents } from "./promotion-pdf-matching.mjs";
const product={barcode:"00012345",brand:"SAMSUNG",model_description:"SAMSUNG TV ABC123",srp:null};
const row={barcode:"00012345",description:"ABC123",brand:"SAMSUNG",sourceColumns:{},memoSrp:10000,tagPrice:8000,warnings:[]};
const ready=(offer=row,catalog=[product],enabled=true)=>matchPromotionComponents([offer],catalog,enabled)[0].ready;
test("single exact barcode fallback requires server capability",()=>{assert.equal(ready(row,[product],false),false);assert.equal(ready(),true);assert.equal(ready(row,[{...product,srp:0}]),true);});
test("fallback retains valid standard SRP and rejects unknown or ambiguous barcodes",()=>{assert.equal(ready(row,[{...product,srp:12000}],false),true);assert.equal(ready({...row,barcode:"00012346"}),false);assert.equal(ready(row,[product,{...product}]),false);});
test("fallback never guesses invalid or missing SRP and rejects bundle terms",()=>{assert.equal(ready({...row,memoSrp:null}),false);assert.equal(ready({...row,warnings:["ambiguous"]}),false);assert.equal(ready(row,[{...product,srp:-1}]),false);assert.equal(ready({...row,description:"BUNDLE ABC123 + DEF456"}),false);});
