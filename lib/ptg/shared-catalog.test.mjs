import test from "node:test";
import assert from "node:assert/strict";
import { readSharedCatalog, useSharedCatalog } from "./shared-catalog.mjs";

function clientFor(fetchRows) {
  return {
    rpc(name, {p_branch_id}) {
      assert.equal(name,"global_catalog_for_branch");
      let codes;
      return {
        in(field, values) { assert.equal(field,"barcode"); codes=values; return this; },
        order(field) { assert.equal(field,"barcode"); return this; },
        range(first,last) { return fetchRows(p_branch_id,codes,first,last); }
      };
    }
  };
}
test("shared lookup requires the paired staging projects", t => {
  const before = {...process.env};
  t.after(() => { process.env=before; });
  process.env.NEXT_PUBLIC_SALES_TRACKER_SUPABASE_URL="https://wghvwtpdlxtlvdveejpd.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://example.invalid";
  assert.equal(useSharedCatalog(),false);
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://rlfdvmiqkbitetatxkju.supabase.co";
  assert.equal(useSharedCatalog(),true);
});
test("authorized branch lookup includes shared-only products across page boundaries",async () => {
  const client=clientFor((branch_id,codes,first,last)=>{
    assert.equal(last-first,999);
    return {data:Array.from({length:first===0?1000:1},(_,i)=>({
      branch_id,barcode:String(i+first),active:true,legacy_product_id:null,srp:0
    }))};
  });
  const rows=await readSharedCatalog(client,[{id:"a"},{id:"b"}]);
  assert.equal(rows.length,2002);
  assert.equal(rows.at(-1).srp,0);
});
test("restricted barcode verification checks each batch and fails closed", async () => {
  const codes=Array.from({length:201},(_,i)=>String(i).padStart(8,"0"));
  const client=clientFor((branch_id,batch)=>{
    assert.ok(batch.length<=100);
    return {data:batch.map(barcode=>({branch_id,barcode,active:true}))};
  });
  assert.deepEqual((await readSharedCatalog(client,[{id:"a"}],codes)).map(r=>r.barcode),codes);
  const row={branch_id:"a",barcode:codes[0],active:true};
  for (const result of [{error:{}},{data:[row,row]},{data:[{...row,branch_id:"b"}]},
      {data:[{...row,barcode:"OTHER"}]},{data:[{...row,active:false}]}]) {
    await assert.rejects(readSharedCatalog(clientFor(()=>result),[{id:"a"}],codes));
  }
});
