import test from "node:test";
import assert from "node:assert/strict";
import {validApproval,sameApproval,storeZip,safeFileName,layouts} from "./megapost-artwork.mjs";
const o={offer_id:"offer",memo_id:"memo",barcode:"00000528",description:"Product",campaign:"Payday",valid_from:"2026-11-28",valid_to:"2026-11-30",source_file:"Memo.pdf",source_page:1,approval_id:"approved",advertised_price:199.95,price_conflict:false};
test("explicit approved amount only; preserve centavos and inclusive dates",()=>{
 assert.equal(validApproval(o,"2026-11-28"),true);assert.equal(validApproval(o,"2026-11-30"),true);
 assert.equal(validApproval(o,"2026-11-27"),false);assert.equal(validApproval(o,"2026-12-01"),false);
 for(const changes of [{approval_id:null},{advertised_price:null},{advertised_price:199.999},{advertised_price:0},{price_conflict:true}])
  assert.equal(validApproval({...o,...changes},"2026-11-29"),false);
});
test("changed approval, price or source blocks export",()=>{
 assert.equal(sameApproval(o,{...o},"2026-11-29"),true);
 for(const changes of [{approval_id:"new"},{advertised_price:199.85},{source_page:2},{valid_to:"2026-12-01"},{description:"Changed"}])
  assert.equal(sameApproval(o,{...o,...changes},"2026-11-29"),false);
});
test("safe names preserve barcode zeros, layout sizes",()=>{
 assert.equal(safeFileName("00000528"),"00000528");assert.equal(safeFileName("../x"),"___x");assert.deepEqual(layouts.square,[1080,1080]);assert.deepEqual(layouts.portrait,[1080,1350]);assert.deepEqual(layouts.story,[1080,1920]);
});
test("ZIP STORE records use standard signatures, known CRC32, offsets",async()=>{
 const bytes=new TextEncoder().encode("123456789"),name="test.txt";
 const blob=storeZip([{name,bytes}]);const z=new Uint8Array(await blob.arrayBuffer());const v=new DataView(z.buffer);
 assert.equal(v.getUint32(0,true),0x04034b50);assert.equal(v.getUint32(14,true),0xcbf43926);
 const offset=30+name.length+bytes.length;assert.equal(v.getUint32(offset,true),0x02014b50);assert.equal(v.getUint32(offset+42,true),0);
 assert.equal(v.getUint32(z.length-22,true),0x06054b50);assert.equal(v.getUint32(z.length-6,true),offset);
 assert.throws(()=>storeZip([{name:"../escape.txt",bytes}]));assert.throws(()=>storeZip([{name,bytes},{name,bytes}]));
});
