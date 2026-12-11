import test from "node:test";
import assert from "node:assert/strict";
import {planReferenceSrps,referenceSrpCandidates} from "./promotion-standard-srp.mjs";
const p={branch_id:"a",barcode:"00012345",model_description:"ACME TV ABC",srp:null};
const ref={barcode:"12345",model_description:" ACME TV ABC ",srp:"12000.00"};
test("missing branch SRPs only; source is the standard register, never memo prices",()=>{
 assert.deepEqual(referenceSrpCandidates([p],["12345"]),["00012345"]);
 assert.deepEqual(planReferenceSrps([p,{...p,branch_id:"b",srp:0},{...p,branch_id:"c",srp:12000}],[ref],["12345"]),[
  {branch_id:"a",barcode:p.barcode,model_description:p.model_description,srp:12000},
  {branch_id:"b",barcode:p.barcode,model_description:p.model_description,srp:12000}]);
});
test("do not overwrite a differing positive SRP or accept duplicate source or product identity",()=>{
 for(const [catalog,refs] of [[[p,{...p,branch_id:"b",srp:10000}],[ref]],[[p],[ref,ref]],[[p,p],[ref]],[[p],[{...ref,model_description:"OTHER MODEL"}]],[[p],[{...ref,srp:0}]]]){
  assert.deepEqual(planReferenceSrps(catalog,refs,["12345"]),[]);
 }
});
