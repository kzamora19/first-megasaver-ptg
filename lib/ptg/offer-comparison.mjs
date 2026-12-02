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

// R6 visible monitoring preview. Never infer a print replacement from a date change alone.
import { reviewOfferConflicts } from "./price-conflicts.mjs";
export function visibleDailyPriceChanges(offers = [], today) {
  const valid = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10) === v;
  if (!valid(today)) return null;
  const d=new Date(today+"T00:00:00Z"); d.setUTCDate(d.getUTCDate()+1);
  const tomorrow=d.toISOString().slice(0,10), grouped=new Map();
  for (const o of offers) {
    const code=String(o?.barcode||"").trim();
    if (!code) continue;
    const key=/^\d+$/.test(code)?code.replace(/^0+(?=\d)/,""):code.toUpperCase();
    const list=grouped.get(key)||[];
    if (!o.id||!list.some(p=>p.id===o.id)) list.push(o);
    grouped.set(key,list);
  }
  const newToday=[],expiringToday=[],expiringTomorrow=[],conflicts=[];
  for (const [barcode, group] of grouped) {
    const dated=group.filter(o=>valid(o.selling_starts_on)&&valid(o.selling_ends_on)&&o.selling_starts_on<=o.selling_ends_on&&!o.early_print_only&&Number.isFinite(Number(o.tag_this))&&Number(o.tag_this)>0);
    const started=dated.filter(o=>o.selling_starts_on===today);
    const endingToday=dated.filter(o=>o.selling_ends_on===today);
    const ending=dated.filter(o=>o.selling_starts_on<=today&&o.selling_ends_on===tomorrow);
    const flagged=group.filter(o=>reviewOfferConflicts(o,group).length>0);
    if(started.length)newToday.push({barcode,offers:started});
    if(endingToday.length)expiringToday.push({barcode,offers:endingToday});
    if(ending.length)expiringTomorrow.push({barcode,offers:ending});
    if(flagged.length)conflicts.push({barcode,offers:flagged});
  }
  return {newToday,expiringToday,expiringTomorrow,conflicts,replacements:null,tomorrow};
}

// Bounded, explicit read-only scan of the same authorized search endpoint.
// This is not a complete price registry or a transactional snapshot.
export async function collectVisibleOfferPages(readPage,{maxPages=10,pageSize=5,signal,onProgress=()=>{}}={}){
 if(typeof readPage!=="function"||!Number.isInteger(maxPages)||maxPages<1||maxPages>10||pageSize!==5)throw Error("Invalid review limit.");
 const offers=[],seen=new Set();let total=null,pages=0;
 for(let page=1;page<=maxPages;page++){
  if(signal?.aborted)throw Error("Price review cancelled.");
  const result=await readPage(page,signal);
  if(signal?.aborted)throw Error("Price review cancelled.");
  if(result?.ok!==true||result.page!==page||!Number.isSafeInteger(result.total)||result.total<0||!Array.isArray(result.products)||result.products.length>pageSize)throw Error("Search page could not be verified. Refresh the review.");
  if(total===null)total=result.total;
  if(result.total!==total)throw Error("Search result count changed during review. Refresh before comparing prices.");
  const expected=Math.min(pageSize,Math.max(0,total-(page-1)*pageSize));
  if(result.products.length!==expected)throw Error("Search page is incomplete. Refresh before comparing prices.");
  for(const row of result.products){
   if(!row||typeof row.id!=="string"||!row.id.trim()||seen.has(row.id))throw Error("Repeated or unidentified offer during review. Refresh before comparing prices.");
   seen.add(row.id);offers.push(row);
  }
  pages=page;onProgress({pages,loaded:offers.length,total});
  if(offers.length===total)break;
 }
 return {offers,total:total??0,pages,completeSearch:offers.length===total};
}
