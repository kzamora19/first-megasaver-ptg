import test from "node:test";
import assert from "node:assert/strict";
import {webcrypto} from "node:crypto";
import {recoverSalesCatalog} from "./catalog-recovery.mjs";
const id="b8504641-c1cb-4273-a3d1-b13da640fd5a";
const rows=[{barcode:"00012345",brand:"Demo",description:"Synthetic item",category:"Appliance",sub_category:"Refrigerator"}];
test("identical catalog reopens original receipt and never calls raw writer",async()=>{
  const calls=[];let completed=false,applied=0,checks=0;
  const rpc=async(name,params)=>{
    calls.push([name,params]);
    if(name==="branchline_begin_import_plan")return {data:{id,committed:completed?1:0,complete:completed}};
    assert.equal(name,"branchline_import_plan_step");
    if(!completed){applied++;completed=true;}
    return {data:{products:1}};
  };
  assert.deepEqual(await recoverSalesCatalog(rows,rpc,async()=>{checks++;},webcrypto),{products:1,recovered:false});
  assert.deepEqual(await recoverSalesCatalog(rows,rpc,async()=>{checks++;},webcrypto),{products:1,recovered:true});
  assert.equal(applied,1);assert.equal(checks,6);
  assert.deepEqual(calls[0][1],calls[2][1]);
  assert.equal(calls[0][1].p_new,false);
  assert.deepEqual(calls[1][1].p_payload,{p_items:rows});
});
test("missing receipt, changed authorization or unavailable recovery never falls back to raw mutation",async()=>{
  const calls=[];
  const rpc=async(name)=>{calls.push(name);return {data:{id,committed:0,complete:false}};};
  let checks=0;
  await assert.rejects(recoverSalesCatalog(rows,rpc,async()=>{if(++checks===2)throw Error("Scope changed");},webcrypto),/Scope changed/);
  assert.deepEqual(calls,["branchline_begin_import_plan"]);
  await assert.rejects(recoverSalesCatalog(rows,async()=>({error:{message:"Unavailable"}}),async()=>{},webcrypto),/recovery unavailable/);
  await assert.rejects(recoverSalesCatalog(rows,rpc,async()=>{},webcrypto),/missing or invalid/);
});

test("partial and excessive receipts cannot confirm a new or replayed catalog batch",async()=>{
  const batch=[...rows,{...rows[0],barcode:"00012346"}];
  for(const committed of [0,1])for(const products of [0,1,3,"2",null]){
    const rpc=async name=>name==="branchline_begin_import_plan"
      ? {data:{id,committed,complete:Boolean(committed)}} : {data:{products}};
    await assert.rejects(recoverSalesCatalog(batch,rpc,async()=>{},webcrypto),/missing or invalid/);
  }
});

test("changing the source during reauthorization cannot alter the digested payload",async()=>{
  const batch=structuredClone(rows);
  const rpc=async(name,params)=>{
    if(name==="branchline_begin_import_plan")return {data:{id,committed:0,complete:false}};
    assert.deepEqual(params.p_payload.p_items,rows);
    return {data:{products:1}};
  };
  await recoverSalesCatalog(batch,rpc,async()=>{batch[0].barcode="00000000";},webcrypto);
});
