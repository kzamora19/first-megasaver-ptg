const fields=["barcode","description","brand","category","sub_category"];
// Current destination content is evidence of matching data, not an import receipt.
// An uncertain write never becomes eligible for replay based on this check.
export function reconcileCatalogRows(expected,actual){
 if(!Array.isArray(expected)||!Array.isArray(actual))throw Error("Invalid catalog comparison.");
 return expected.map(row=>{
  const matches=actual.filter(a=>a?.barcode===row.barcode);
  const state=matches.length!==1?matches.length?"ambiguous":"missing":fields.every(k=>String(matches[0][k]??"").trim()===String(row[k]??"").trim())?"matches":"differs";
  return {barcode:row.barcode,state,fields:state==="differs"?fields.filter(k=>String(matches[0][k]??"").trim()!==String(row[k]??"").trim()):[]};
 });
}
