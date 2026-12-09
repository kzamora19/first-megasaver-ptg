// A single intake, with explicit routing for potentially restricted PDF prices.
export const sourceRoutes = ["workbook","promotion","subdealer"] as const;
export type SourceRoute = typeof sourceRoutes[number];
export type IntakeRow = {file:File;digest:string;route:SourceRoute|"";duplicateOf?:string;error?:string};
export const restrictedMemoHint = (text:string) => /\b(?:SUBCON\s*[-–]\s*\d+|SUBD?20\d{2}\s*[-–]\s*\d+|SUB\s*[- ]?DEALER\s+(?:PRICE|MEMO|PROMO|PROMOTIONS?))\b/i.test(text);
export async function reviewIntake(files:File[],cryptoApi=globalThis.crypto):Promise<IntakeRow[]>{
  const mb=1024*1024;
  if(!files.length || files.length>80 || files.reduce((n,f)=>n+f.size,0)>160*mb)throw Error("Choose 1–80 original files, up to 160 MB combined.");
  if(new Set(files.map(f=>f.name)).size!==files.length)throw Error("Source filenames must be unique.");
  if(!cryptoApi?.subtle)throw Error("Secure source identity verification is unavailable.");
  const seen=new Map<string,string>(), rows:IntakeRow[]=[];
  for(const file of files){
    const pdf=/\.pdf$/i.test(file.name),workbook=/\.(xlsx|xls|xlsm|csv)$/i.test(file.name);
    if(!file.size || file.size>20*mb || (!pdf&&!workbook)){
      rows.push({file,digest:"",route:"",error:"Unsupported or empty source, or file exceeds 20 MB."});continue;
    }
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(pdf && new TextDecoder().decode(bytes.slice(0,5))!=="%PDF-"){
      rows.push({file,digest:"",route:"",error:"The file does not have a PDF header."});continue;
    }
    const digest=Array.from(new Uint8Array(await cryptoApi.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
    const duplicateOf=seen.get(digest);
    if(duplicateOf&&restrictedMemoHint(file.name)){
      const original=rows.find(row=>row.digest===digest&&!row.duplicateOf);
      if(original)original.route="subdealer";
    }
    if(!duplicateOf)seen.set(digest,file.name);
    rows.push({file,digest,route:workbook?"workbook":restrictedMemoHint(file.name)?"subdealer":"",duplicateOf});
  }
  return rows;
}
export function groupIntake(rows:IntakeRow[]){
  const groups:Record<SourceRoute,File[]>={workbook:[],promotion:[],subdealer:[]};
  for(const row of rows){
    if(row.duplicateOf)continue;
    if(row.error||!row.route||!sourceRoutes.includes(row.route))throw Error("Resolve every source before routing.");
    if(/\.pdf$/i.test(row.file.name)!==(row.route!=="workbook"))throw Error("Source format does not match its selected route.");
    if(row.route==="promotion"&&rows.some(other=>other.digest===row.digest&&restrictedMemoHint(other.file.name)))throw Error("Restricted memo must use the Subdealer route.");
    groups[row.route].push(row.file);
  }
  if(!Object.values(groups).some(g=>g.length))throw Error("No distinct valid sources selected.");
  return groups;
}
