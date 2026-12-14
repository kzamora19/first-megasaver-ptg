// Same canonical single-step digest as Sales Tracker's reviewed import plan.
// No persisted customer/catalog payload, no fallback to an unguarded writer.
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>[k,canonical(value[k])])) : value;
export async function recoverSalesCatalog(rows, rpc, authorize, cryptoApi=globalThis.crypto) {
  if (!Array.isArray(rows)||!rows.length||!cryptoApi?.subtle) throw Error("Reviewed catalog and secure recovery required.");
  const params={p_items:structuredClone(rows)},operation="import_unified_products";
  const bytes=await cryptoApi.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(canonical(["branchline-import-plan-v1",[{rpc:operation,params}]]))));
  const digest=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
  await authorize();
  const begin=await rpc("branchline_begin_import_plan",{p_digest:digest,p_steps:1,p_new:false});
  if(begin?.error)throw Error("Catalog recovery unavailable: "+begin.error.message);
  const plan=begin?.data;
  if(!plan||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(plan.id||"")||![0,1].includes(plan.committed)||plan.complete!==(plan.committed===1))throw Error("Invalid catalog recovery plan response.");
  await authorize();
  const result=await rpc("branchline_import_plan_step",{p_plan:plan.id,p_index:0,p_operation:operation,p_payload:params});
  if(result?.error)throw Error("Catalog receipt could not be confirmed: "+result.error.message);
  const count=result?.data?.products;
  if(!Number.isSafeInteger(count)||count!==params.p_items.length)throw Error("Catalog receipt is missing or invalid.");
  await authorize();
  return {products:count,recovered:plan.complete};
}
