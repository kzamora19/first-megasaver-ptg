import test from "node:test";
import assert from "node:assert/strict";
import {inspectDraft,draftIdentity,nextDraft,repairDraft,encodeDraftBackup,decodeDraftBackup} from "./r6-draft-recovery.mjs";
const now="2026-12-01T00:00:00.000Z",valid=v=>!!v&&typeof v.title==="string"&&v.title.length<=60;
const item=title=>({title});
test("atomic revision protocol retains exactly the preceding committed version",()=>{
 const one=nextDraft(undefined,item("one"),draftIdentity(),valid,now);
 const two=nextDraft(one,item("two"),draftIdentity(one.current),valid,now);
 const three=nextDraft(two,item("three"),draftIdentity(two.current),valid,now);
 assert.equal(one.current.revision,1);assert.equal(three.current.revision,3);
 assert.deepEqual(three.previous,two.current);assert.deepEqual(two.previous,one.current);
 assert.deepEqual(one.current.value,item("one"));assert.equal(inspectDraft(three,valid).damaged,false);
});
test("stale writer and malformed history never become an empty draft",()=>{
 const one=nextDraft(undefined,item("one"),draftIdentity(),valid,now);
 assert.throws(()=>nextDraft(one,item("stale"),draftIdentity(),valid,now),e=>e.code==="conflict");
 assert.throws(()=>nextDraft(one,{title:1},draftIdentity(one.current),valid,now),e=>e.code==="invalid");
 for(const raw of [null,{}, {current:{...one.current,savedAt:"invalid"}}, {...one,previous:null}, {...one,previous:one.current}]){
  assert.equal(inspectDraft(raw,valid).damaged,true);
  assert.throws(()=>nextDraft(raw,item("unsafe"),draftIdentity(),valid,now),e=>e.code==="damaged");
 }
});
test("damaged history preserves surviving previous revision; repair requires damage and valid data",()=>{
 const one=nextDraft(undefined,item("one"),draftIdentity(),valid,now);
 const corrupt={current:{version:1,revision:2,savedAt:now,value:{title:5}},previous:one.current};
 assert.equal(inspectDraft(corrupt,valid).current,undefined);
 assert.deepEqual(inspectDraft(corrupt,valid).previous,one.current);
 const repaired=repairDraft(corrupt,item("recovered"),valid,now);
 assert.deepEqual(repaired.previous,one.current);
 assert.equal(repaired.current.revision,3);
 assert.equal(inspectDraft(repaired,valid).damaged,false);
 assert.throws(()=>repairDraft(one,item("wrong"),valid,now),e=>e.code==="conflict");
 assert.throws(()=>repairDraft(corrupt,{title:5},valid,now),e=>e.code==="invalid");
 assert.equal(corrupt.current.value.title,5);
});
test("portable backup contains only the validated value and matching sample editor envelope",()=>{
 const backup=encodeDraftBackup("megaframe",item("unsaved"),valid);
 assert.deepEqual(decodeDraftBackup("megaframe",backup,valid),item("unsaved"));
 assert.throws(()=>decodeDraftBackup("megaflyer",backup,valid));
 assert.throws(()=>decodeDraftBackup("megaframe","{",valid));
 assert.throws(()=>decodeDraftBackup("megaframe",backup.replace('"version":1','"version":9'),valid));
 assert.throws(()=>encodeDraftBackup("production",item("x"),valid));
 assert.throws(()=>encodeDraftBackup("megapost",{title:1},valid));
});

test("R6 repaired lineage rejects a stale writer even if the revision number matches",()=>{
 const one=nextDraft(undefined,item("one"),draftIdentity(),valid,now);
 const repaired=repairDraft({current:null,previous:undefined},item("restored"),valid,now);
 assert.equal(one.current.revision,repaired.current.revision);
 assert.notEqual(one.current.token,repaired.current.token);
 assert.throws(()=>nextDraft(repaired,item("stale"),draftIdentity(one.current),valid,now),e=>e.code==="conflict");
 // Original pre-token saves remain recoverable; their next commit receives a token.
 const legacy={current:{version:1,revision:5,savedAt:now,value:item("legacy")}};
 const advanced=nextDraft(legacy,item("new"),draftIdentity(legacy.current),valid,now);
 assert.equal(advanced.current.revision,6);assert.ok(advanced.current.token);
});
