import test from "node:test";
import assert from "node:assert/strict";
import {compareInstalledTags} from "./installed-tag-review.mjs";
const row={branch:"STG",barcode:"000123",campaign:"Regular",remarks:"Unit only",installedOn:"2026-12-01",price:100,confirmed:true};
const offer={registry_offer_id:"a",eligible_for_price_tag:true,registry_branch_code:"STG",barcode:row.barcode,campaign:"Regular",remarks:"UNIT ONLY",tag_this:120,selling_starts_on:"2026-12-01",selling_ends_on:"2026-12-31"};
const compare=(rows,offers)=>compareInstalledTags(rows,offers,"STG","2026-12-02");
test("confirmed exact branch and variant difference, never automatic offer selection",()=>{
 assert.equal(compare([row],[offer])[0].status,"Review replacement");
 assert.equal(compare([row],[{...offer,tag_this:100}])[0].status,"Price unchanged");
 for(const o of [{...offer,registry_branch_code:"OTHER"},{...offer,remarks:"Free Installation"},{...offer,barcode:"123"},{...offer,selling_ends_on:"2026-12-01"},{...offer,eligible_for_price_tag:false}])assert.equal(compare([row],[o])[0].newPrice,null);
 assert.equal(compare([row],[offer,{...offer,registry_offer_id:"b"}])[0].newPrice,null);
});
test("reject unconfirmed history and conflicting physical display records",()=>{
 assert.throws(()=>compare([{...row,confirmed:false}],[offer]),/confirmed/);
 assert.throws(()=>compare([{...row,branch:"CAU"}],[offer]),/same branch/);
 assert.throws(()=>compare([{...row,installedOn:"2026-12-03"}],[offer]),/installed date/);
 assert.equal(compare([row,{...row,price:90}],[offer])[0].status,"Conflicting display history");
});
