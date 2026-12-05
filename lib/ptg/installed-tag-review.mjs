// Physical display history must be explicitly supplied by an authorized operator.
// No assumption that a browser print dialog produced or installed a tag.
const norm=v=>String(v??"").trim().toUpperCase().replace(/\s+/g," ");
const variant=v=>/UNIT\s*ONLY|WITHOUT\s*INSTALLATION/.test(norm(v))?"UNIT_ONLY":/FREE\s*(?:FIRST\s*\d+\s*FT\s*)?INSTALLATION|WITH\s*INSTALLATION/.test(norm(v))?"INSTALLATION":norm(v)||"STANDARD";
const key=(barcode,campaign,remarks)=>JSON.stringify([String(barcode??"").trim(),norm(campaign)||"REGULAR",variant(remarks)]);
const amount=v=>typeof v==="number"&&Number.isFinite(v)&&v>0?v:null;
const validDate=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export function compareInstalledTags(history,verifiedOffers,branch,today){
 if(!norm(branch)||!validDate(today)||!Array.isArray(history)||history.length>1000)throw Error("Provide a valid branch, date and up to 1,000 confirmed tag records.");
 const latest=new Map(),ambiguous=new Set(),current=new Map();
 for(const r of history){
  if(!r||norm(r.branch)!==norm(branch)||typeof r.barcode!=="string"||!r.barcode.trim()||!validDate(r.installedOn)||r.installedOn>today||amount(r.price)===null||r.confirmed!==true)throw Error("Every record must contain the same branch, exact text barcode, confirmed installed date and positive numeric price.");
  const k=key(r.barcode,r.campaign,r.remarks),previous=latest.get(k);
  if(!previous||r.installedOn>previous.installedOn){latest.set(k,r);ambiguous.delete(k);}
  else if(r.installedOn===previous.installedOn&&r.price!==previous.price)ambiguous.add(k);
 }
 for(const o of verifiedOffers||[]){
  if(!o?.registry_offer_id||o.eligible_for_price_tag!==true||norm(o.registry_branch_code)!==norm(branch)||amount(o.tag_this)===null||o.early_print_only||!validDate(o.selling_starts_on)||!validDate(o.selling_ends_on)||o.selling_starts_on>today||o.selling_ends_on<today)continue;
  const k=key(o.barcode,o.campaign,o.remarks),list=current.get(k)||[];
  if(!list.some(x=>x.registry_offer_id===o.registry_offer_id))list.push(o);
  current.set(k,list);
 }
 return [...latest].map(([k,r])=>{
  const offers=current.get(k)||[],o=offers.length===1?offers[0]:null;
  const status=ambiguous.has(k)?"Conflicting display history":!o?"Current matching approved offer unavailable or ambiguous":Math.round(o.tag_this*100)!==Math.round(r.price*100)?"Review replacement":"Price unchanged";
  return {key:k,barcode:r.barcode,campaign:norm(r.campaign)||"REGULAR",variant:variant(r.remarks),installedOn:r.installedOn,oldPrice:r.price,newPrice:o?.tag_this??null,offerId:o?.registry_offer_id??null,status};
 });
}
