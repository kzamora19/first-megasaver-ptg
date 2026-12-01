import test from "node:test";
import assert from "node:assert/strict";
import {validApproval,sameApproval,selectedPromoPrice,sameSelectedPromo,selectedArtworkPrice,sameSelectedArtwork,storeZip,safeFileName,layouts} from "./megapost-artwork.mjs";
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

test("selected active PTG tag price replaces duplicate approval, even with multiple distinct memos",()=>{
 const tag={...o,approval_id:null,advertised_price:null,tag_price:1939,price_conflict:true};
 assert.equal(selectedPromoPrice(tag,"2026-11-29"),1939);
 assert.equal(selectedPromoPrice({...tag,tag_price:1869},"2026-11-29"),1869);
 assert.equal(selectedPromoPrice(tag,"2026-11-27"),null);
 assert.equal(selectedPromoPrice(tag,"2026-12-01"),null);
 for(const change of [{tag_price:0},{tag_price:NaN},{tag_price:-1},{tag_price:19.999},{source_page:0},{memo_id:""}])
  assert.equal(selectedPromoPrice({...tag,...change},"2026-11-29"),null);
 assert.equal(sameSelectedPromo(tag,{...tag},"2026-11-29"),true);
 for(const change of [{tag_price:1869},{source_page:2},{memo_id:"different"},{price_conflict:false}])
  assert.equal(sameSelectedPromo(tag,{...tag,...change},"2026-11-29"),false);
 assert.equal(sameSelectedPromo(tag,null,"2026-11-29"),false);
 assert.equal(selectedPromoPrice(o,"2026-11-29"),199.95);
});

test("legacy public retail row preserves exact terms and rejects a changed source",()=>{
 const row={...o,offer_id:"legacy:00000000-0000-0000-0000-000000000001",source_kind:"legacy",source_page:0,offer_terms:"UNIT ONLY",tag_price:17565,approval_id:null,advertised_price:null};
 assert.equal(selectedArtworkPrice(row,"2026-11-29"),17565);
 assert.equal(selectedArtworkPrice(row,"2026-12-01"),null);
 assert.equal(selectedArtworkPrice({...row,source_kind:undefined},"2026-11-29"),null);
 assert.equal(sameSelectedArtwork(row,{...row},"2026-11-29"),true);
 assert.equal(sameSelectedArtwork(row,{...row,offer_terms:"FREE 10FT INSTALLATION"},"2026-11-29"),false);
});
test("regular SRP artwork uses separately verified source and never masquerades as a promotion",()=>{
 const row={...o,offer_id:"srp:00000000-0000-0000-0000-000000000003",source_kind:"srp",source_page:0,valid_from:"",valid_to:"",display_srp:39595,tag_price:39595,source_file:"SRP.xlsx"};
 assert.equal(selectedPromoPrice(row,"2026-11-29"),null);
 assert.equal(selectedArtworkPrice(row,"2026-11-29"),39595);
 assert.equal(sameSelectedArtwork(row,{...row},"2026-11-29"),true);
 assert.equal(sameSelectedArtwork(row,{...row,display_srp:39995,tag_price:39995},"2026-11-29"),false);
 assert.equal(selectedArtworkPrice({...row,tag_price:1},"2026-11-29"),null);
});
