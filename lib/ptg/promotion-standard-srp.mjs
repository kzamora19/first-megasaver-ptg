export const normalizeSrpBarcode = value => {
  const code = String(value ?? "").trim();
  return /^\d{1,7}$/.test(code) ? code.padStart(8,"0") : code;
};
const model = value => String(value ?? "").trim().toUpperCase().replace(/\s+/g," ");
const positive = value => value !== null && value !== "" && Number.isFinite(Number(value)) && Number(value)>0 &&
  Number(value)<=9999999999.99 && Math.abs(Number(value)-Math.round(Number(value)*100)/100)<1e-8;
export const missingSrp = value => value === null || value === 0 || value === "0" || value === "0.00";
export function referenceSrpCandidates(catalog, selectedBarcodes) {
 const wanted=new Set(selectedBarcodes.map(normalizeSrpBarcode));
 return [...new Set(catalog.filter(p=>wanted.has(normalizeSrpBarcode(p.barcode))&&missingSrp(p.srp))
  .map(p=>normalizeSrpBarcode(p.barcode)))];
}
export function planReferenceSrps(catalog, referenceRows, selectedBarcodes) {
 const candidates=new Set(referenceSrpCandidates(catalog,selectedBarcodes));
 const refs=new Map();
 for(const ref of referenceRows){
  const key=normalizeSrpBarcode(ref.barcode);
  if(!candidates.has(key))continue;
  refs.set(key,[...(refs.get(key)||[]),ref]);
 }
 const byCode=new Map();
 for(const p of catalog){
  const key=normalizeSrpBarcode(p.barcode);
  if(candidates.has(key))byCode.set(key,[...(byCode.get(key)||[]),p]);
 }
 const repairs=[];
 for(const [key,products] of byCode){
  const reference=refs.get(key)||[];
  if(reference.length!==1||!positive(reference[0].srp)||!model(reference[0].model_description))continue;
  const srp=Number(reference[0].srp), description=model(reference[0].model_description);
  // Conflicting descriptions, duplicate branch barcodes and existing differing
  // standard prices require separate review rather than an automated update.
  if(new Set(products.map(p=>p.branch_id)).size!==products.length||
     products.some(p=>model(p.model_description)!==description||
       (!missingSrp(p.srp)&&(!positive(p.srp)||Number(p.srp)!==srp))))continue;
  for(const p of products)if(missingSrp(p.srp))repairs.push({branch_id:p.branch_id,barcode:p.barcode,model_description:p.model_description,srp});
 }
 return repairs;
}
