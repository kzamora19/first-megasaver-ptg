import test from "node:test";
import assert from "node:assert/strict";
import {isolateCatalogRows} from "./catalog-import-review.mjs";
const complete={barcode:"00000001",brand:"LG",description:"LG SPEAKER",category:"AUDIO",sub_category:"SPEAKER"};
const pine={barcode:"00065415",brand:"",description:"EXTREME ACCORDION (PINE COLOR)",category:"HOME DECOR",sub_category:"BLINDS/CURTAINS"};
const teak={...pine,barcode:"00065416",description:"EXTREME ACCORDION (TEAK COLOR)"};
const partial={...complete,barcode:"00000002",sub_category:""};
const error=barcode=>({severity:"ERROR",issue:"IMPORT_VALIDATION",message:"Barcode "+barcode+": a new catalog item needs brand and description in Branchline. The missing fields remain blank; correct the source or import another data type."});
const preview={catalog:[complete,pine,teak,partial],issues:[error(pine.barcode),error(teak.barcode)],valid:false,sales:[],daily:[],inventory:[]};
test("missing brands and subcategories are accepted in both catalogs",()=>{
 const r=isolateCatalogRows(preview,["catalog","ptg-catalog"]);
 assert.equal(r.preview.valid,true);
 assert.deepEqual(r.preview.catalog,[complete,pine,teak,partial]);
 assert.deepEqual(r.ptgRows,[complete,pine,teak,partial]);
 assert.equal(r.deferred.length,0);
 assert.equal(r.preview.issues.filter(x=>x.issue==="CATALOG_METADATA_MISSING").length,3);
 assert.equal(preview.catalog.length,4);assert.equal(preview.valid,false);
});
test("keep source conflicts and unknown errors blocking",()=>{
 for(const e of [{severity:"ERROR",issue:"SRP_CONFLICT",message:"Conflicting price"},{...error(pine.barcode),issue:"OTHER"},{...error(complete.barcode)}]){
  const r=isolateCatalogRows({...preview,issues:[...preview.issues,e]},["catalog","ptg-catalog"]);
  assert.equal(r.preview.valid,false);assert.ok(r.preview.issues.includes(e));
 }
});
test("inventory and historical sales preserve original strict review",()=>{
 for(const op of ["inventory","sales","daily","ptg-memos"]){
  const r=isolateCatalogRows(preview,["catalog",op]);assert.equal(r.preview,preview);assert.equal(r.partial,false);assert.equal(r.deferred.length,0);
 }
});
test("missing metadata is not invented; missing identity is deferred",()=>{
 const r=isolateCatalogRows({catalog:[pine,teak],issues:[],valid:true},["ptg-catalog"]);assert.equal(r.ptgRows.length,2);assert.equal(r.deferred.length,0);assert.equal(r.ptgRows[0].brand,"");
 const invalid=isolateCatalogRows({catalog:[{...pine,description:""}],issues:[error(pine.barcode)],valid:false},["catalog","ptg-catalog"]);assert.equal(invalid.ptgRows.length,0);assert.equal(invalid.preview.catalog.length,0);assert.equal(invalid.deferred.length,2);
});
