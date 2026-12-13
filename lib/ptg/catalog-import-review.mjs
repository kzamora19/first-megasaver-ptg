// Catalog metadata may be incomplete. Only missing product identity or
// independent validation errors prevent a save. Missing fields are blank.
const missing = v => v == null || String(v).trim()==="";
const absentClass = v => missing(v) || /^(UNCLASSIFIED|UNKNOWN|N\/A)$/i.test(String(v).trim());
const brandOrDescriptionError = /^Barcode (.+): a new catalog item needs brand and description in Branchline\. The missing fields remain blank; correct the source or import another data type\.$/;
const normalize = v => String(v??"").trim().toLowerCase();
export function isolateCatalogRows(preview,operations){
  const catalog=preview?.catalog??[];
  const catalogOnly=operations.length>0&&operations.every(op=>op==="catalog"||op==="ptg-catalog");
  if(!preview||!catalogOnly)return {preview,ptgRows:catalog,deferred:[],partial:false};
  const rows=catalog.map(row=>({...row,brand:absentClass(row.brand)?"":row.brand,category:absentClass(row.category)?"":row.category,sub_category:absentClass(row.sub_category)?"":row.sub_category}));
  const deferred=[],blocked=new Set(),byCode=new Map(rows.map(row=>[normalize(row.barcode),row]));
  const issues=preview.issues.flatMap(issue=>{
    if(!operations.includes("catalog")||issue.severity!=="ERROR"||issue.issue!=="IMPORT_VALIDATION")return [issue];
    const match=brandOrDescriptionError.exec(issue.message);
    const row=match&&byCode.get(normalize(match[1]));
    if(!row)return [issue];
    if(!missing(row.barcode)&&!missing(row.description)&&missing(row.brand))return [];
    if(!missing(row.brand)&&!missing(row.description))return [issue];
    const code=normalize(row.barcode);
    if(!blocked.has(code))deferred.push({destination:"Sales Tracker",barcode:row.barcode,description:row.description,reason:"Missing required barcode or description"});
    blocked.add(code);return [];
  });
  let ptgRows=rows;
  if(operations.includes("ptg-catalog"))ptgRows=rows.filter(row=>{
    if(!missing(row.barcode)&&!missing(row.description))return true;
    deferred.push({destination:"PTG Product Master",barcode:row.barcode,description:row.description,reason:"Missing required barcode or description"});return false;
  });
  for(const row of rows)if(!missing(row.barcode)&&!missing(row.description)){
    const fields=[["brand",row.brand],["category",row.category],["subcategory",row.sub_category]].filter(([,v])=>missing(v)).map(([k])=>k);
    if(fields.length)issues.push({severity:"WARNING",issue:"CATALOG_METADATA_MISSING",message:"Barcode "+row.barcode+": import allowed; missing "+fields.join(", ")+" will remain blank unless already confirmed in the destination."});
  }
  return {preview:{...preview,catalog:rows.filter(row=>!blocked.has(normalize(row.barcode))),issues,valid:!issues.some(issue=>issue.severity==="ERROR")},ptgRows,deferred,partial:true};
}
