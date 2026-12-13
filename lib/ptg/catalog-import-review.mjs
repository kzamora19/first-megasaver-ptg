// A catalog-only import is non-destructive per product. Defer incomplete
// rows, not the whole catalog. Other validation failures remain blocking,
// especially inventory replacement, historical sales and source conflicts.
const missing = value => value == null || String(value).trim()==="";
const absentClass = value => missing(value) || /^(UNCLASSIFIED|UNKNOWN|N\/A)$/i.test(String(value).trim());
const brandOrDescriptionError = /^Barcode (.+): a new catalog item needs brand and description in Branchline\. The missing fields remain blank; correct the source or import another data type\.$/;
const normalize = value => String(value??"").trim().toLowerCase();
export function isolateCatalogRows(preview,operations){
  const catalog=preview?.catalog??[];
  const catalogOnly=operations.length>0&&operations.every(op=>op==="catalog"||op==="ptg-catalog");
  if(!preview||!catalogOnly)return {preview,ptgRows:catalog,deferred:[],partial:false};
  const deferred=[],blocked=new Set(),byCode=new Map(catalog.map(row=>[normalize(row.barcode),row]));
  const issues=preview.issues.filter(issue=>{
    if(!operations.includes("catalog")||issue.severity!=="ERROR"||issue.issue!=="IMPORT_VALIDATION")return true;
    const match=brandOrDescriptionError.exec(issue.message);
    const row=match&&byCode.get(normalize(match[1]));
    if(!row||(!missing(row.brand)&&!missing(row.description)))return true;
    const code=normalize(row.barcode);
    if(!blocked.has(code))deferred.push({destination:"Sales Tracker",barcode:row.barcode,description:row.description,reason:"New branch product requires confirmed "+[missing(row.brand)?"brand":"",missing(row.description)?"description":""].filter(Boolean).join(" and ")});
    blocked.add(code);
    return false;
  });
  let ptgRows=catalog;
  if(operations.includes("ptg-catalog")){
    ptgRows=catalog.filter(row=>{
      const fields=[["barcode",row.barcode,missing],["description",row.description,missing],["brand",row.brand,absentClass],["category",row.category,absentClass],["subcategory",row.sub_category,absentClass]];
      const incomplete=fields.filter(([,value,check])=>check(value)).map(([name])=>name);
      if(!incomplete.length)return true;
      deferred.push({destination:"PTG Product Master",barcode:row.barcode,description:row.description,reason:"Missing or unconfirmed "+incomplete.join(", ")});
      return false;
    });
  }
  return {preview:{...preview,catalog:catalog.filter(row=>!blocked.has(normalize(row.barcode))),issues,valid:!issues.some(issue=>issue.severity==="ERROR")},ptgRows,deferred,partial:true};
}
