// Read-only comparison of already-loaded offers. Does not fetch hidden prices,
// claim to represent complete memo history, or change the selected tag price.
export function visibleOffersForBarcode(selected, results = [], queue = [], options = {}) {
  if (!selected) return [];
  const barcode = String(selected.barcode || "").trim();
  const isAllowed = product => options.includeSubdealer || String(product.campaign || "").toUpperCase() !== "SUBDEALER";
  const ids = new Set();
  const output = [];
  for (const product of [selected, ...(results || []), ...(queue || [])]) {
    if (!product || (barcode && String(product.barcode || "").trim() !== barcode)) continue;
    if (!barcode && product !== selected) continue;
    if (!isAllowed(product)) continue;
    const id = String(product.id || "");
    if (id && ids.has(id)) continue;
    if (!id && output.some(other => other === product)) continue;
    if (id) ids.add(id);
    output.push(product);
  }
  return output;
}

export function memoEntriesForOffer(product) {
  const memos = Array.isArray(product?.price_memos)
    ? product.price_memos
    : product?.price_memos ? [product.price_memos] : [];
  const seen = new Set();
  return memos.filter(memo => {
    if (!memo) return false;
    const id = [memo.memo_id, memo.period, memo.created_at, memo.source_file].map(v => String(v || "")).join("|");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// R6: only currently authorized loaded offers, never a full history or automatic price selection.
export function visiblePriceTimeline(offers=[],today){
  const valid=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
  const positive=v=>Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;
  const result=offers.map(o=>{
    const start=o.selling_starts_on,end=o.selling_ends_on,dated=valid(start)&&valid(end)&&end>=start&&valid(today);
    const status=dated?(today<start?"Upcoming":today>end?"Expired":"Within selling period"):(start||end?"Verify dates":"Undated offer");
    return {id:String(o.id||""),campaign:String(o.campaign||"Regular / unspecified"),start:valid(start)?start:null,end:valid(end)?end:null,status,price:positive(o.tag_this),early:o.early_print_only===true};
  });
  return result.sort((a,b)=>(a.start||"9999-99-99").localeCompare(b.start||"9999-99-99")||a.campaign.localeCompare(b.campaign));
}
