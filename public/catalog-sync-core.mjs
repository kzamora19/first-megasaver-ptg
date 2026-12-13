// Exact-barcode, missing-only classification. The caller must supply verified
// database records, not uncommitted spreadsheet values. No price or stock fields.
export const codeKey=v=>{const x=String(v??"").trim();return /^\d{1,8}$/.test(x)?x.padStart(8,"0"):"";};
const label=v=>String(v??"").trim().toUpperCase().replace(/\s+/g," ");
const compact=v=>label(v).replace(/[^A-Z0-9]/g,"");
export const missing=v=>["","UNCLASSIFIED","UNKNOWN","N/A"].includes(label(v));
const unsafe=new Set(["","UNCLASSIFIED","UNKNOWN","N/A","LA","AMERICAN","FISHER","G","BUNDLE","BUY1 GET1","OTHERS","FREE","*FREE","UNASSIGNED","*UNASSIGNED"]);
const one=values=>{const a=[...new Set(values.filter(Boolean))];return a.length===1?a[0]:null;};
const index=(rows)=>{const m=new Map();for(const row of rows){const k=codeKey(row.barcode);if(k)m.set(k,[...(m.get(k)||[]),row]);}return m;};
export function planCatalogSync({products,masters,memos,taxonomy,selectedCodes}){
  const selected=new Set(selectedCodes.map(codeKey).filter(Boolean)), byProducts=index(products), byMaster=index(masters), byMemo=index(memos);
  const categories=new Set(taxonomy.map(r=>label(r.category)).filter(x=>!unsafe.has(x)));
  const subParents=new Map(), pairs=new Set(), pairEvidence=new Map();
  for(const r of taxonomy){
    const c=label(r.category),s=label(r.sub_category);
    if(!c||!s||unsafe.has(c)||unsafe.has(s))continue;
    const pair=c+"\0"+s;
    pairs.add(pair);
    if(!pairEvidence.has(pair))pairEvidence.set(pair,new Set());
    const code=codeKey(r.barcode);if(code)pairEvidence.get(pair).add(code);
  }
  for(const [pair,evidence] of pairEvidence){
    if(evidence.size<3)continue;
    const [c,s]=pair.split("\0");
    if(!subParents.has(s))subParents.set(s,new Set());
    subParents.get(s).add(c);
  }
  const sales=[],ptg=[],issues=[];
  for(const barcode of selected){
    const branch=byProducts.get(barcode)||[], master=byMaster.get(barcode)||[], memo=byMemo.get(barcode)||[];
    const dest=[...branch,...master];
    if(!dest.length||!dest.some(r=>missing(r.brand)||missing(r.category)||missing(r.sub_category)))continue;
    if(master.length>1||new Set(branch.map(p=>p.branch_id)).size!==branch.length){issues.push({barcode,reason:"Duplicate catalog identity"});continue;}
    const description=one(dest.map(p=>compact(p.model_description??p.description)));
    if(!description||dest.some(p=>!compact(p.model_description??p.description))){issues.push({barcode,reason:"Description conflict"});continue;}
    // Existing classifications are evidence, never rewritten. Require every
    // nonblank source brand/category to agree after taxonomy mapping.
    const sources=[...master.filter(p=>!missing(p.brand)||!missing(p.category)),...memo.filter(p=>!missing(p.brand)||!missing(p.category)),...branch.filter(p=>!missing(p.brand)||!missing(p.category))];
    const mapped=[];
    let invalid=false;
    for(const s of sources){
      let brand=missing(s.brand)?"":label(s.brand),category=missing(s.category)?"":label(s.category),sub=missing(s.sub_category)?"":label(s.sub_category);
      if(brand&&unsafe.has(brand)||category&&unsafe.has(category)||sub&&unsafe.has(sub)){invalid=true;break;}
      if(s.model!=null&&(!compact(s.model)||compact(s.model).length<4||!description.includes(compact(s.model)))){invalid=true;break;}
      if(category&&!categories.has(category)){
        const parent=subParents.get(category);
        if(parent?.size!==1){invalid=true;break;}
        sub=sub||category;category=[...parent][0];
      }
      if(category&&sub&&!pairs.has(category+"\0"+sub)){invalid=true;break;}
      mapped.push({brand,category,sub});
    }
    const brand=one(mapped.map(s=>s.brand)),category=one(mapped.map(s=>s.category)),sub=one(mapped.map(s=>s.sub));
    if(invalid||!brand||!category||!description.includes(compact(brand))||
      new Set(mapped.map(s=>s.sub).filter(Boolean)).size>1||
      sub&&!pairs.has(category+"\0"+sub)){
      issues.push({barcode,reason:"Insufficient or conflicting verified classification"});continue;
    }
    // Do not silently replace an established classification even if it is
    // mapped to another taxonomy label. Flag that product instead.
    if(dest.some(p=>(!missing(p.brand)&&label(p.brand)!==brand)||(!missing(p.category)&&label(p.category)!==category)||
      (!missing(p.sub_category)&&(!sub||label(p.sub_category)!==sub)))){
      issues.push({barcode,reason:"Existing classification disagrees"});continue;
    }
    const add=(row,target)=>{
      const changes={};
      if(missing(row.brand))changes.brand=brand;
      if(missing(row.category))changes.category=category;
      if(sub&&missing(row.sub_category))changes.sub_category=sub;
      if(Object.keys(changes).length)target.push({id:row.id,barcode:row.barcode,branch_id:row.branch_id,
        description:row.model_description??row.description,before:{brand:row.brand,category:row.category,sub_category:row.sub_category},changes});
    };
    branch.forEach(p=>add(p,sales));master.forEach(p=>add(p,ptg));
  }
  return {sales,ptg,issues};
}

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

const slice = (rows, size) => Array.from({length:Math.ceil(rows.length/size)},(_,i)=>rows.slice(i*size,(i+1)*size));
const variants = (codes) => [...new Set(codes.flatMap(c=>[c,c.replace(/^0+(?=\d)/,"")]))];
const plain = (v) => String(v??"").trim().toUpperCase();
async function page(request){
  const rows=[];
  for(let first=0;first<100000;first+=500){
    const {data,error}=await request(first);
    if(error||!data)throw new Error("Could not read complete catalog evidence.");
    rows.push(...data);
    if(data.length<500)return rows;
  }
  throw new Error("Catalog evidence limit reached; no incomplete plan was applied.");
}
async function patch(client,table,row){
  const description=table==="products"?"model_description":"description";
  let q=client.from(table).update({...row.changes,updated_at:new Date().toISOString()}).eq("id",row.id).eq("barcode",row.barcode).eq(description,row.description);
  if(table==="products")q=q.eq("branch_id",row.branch_id).eq("active",true);
  for(const field of ["brand","category","sub_category"]){
    const before=row.before[field];
    q=before==null?q.is(field,null):q.eq(field,before);
  }
  const {data,error}=await q.select("id,brand,category,sub_category");
  if(error||data?.length!==1)throw new Error("Catalog changed or write permission denied: "+row.barcode);
  if(Object.entries(row.changes).some(([k,v])=>plain(data[0][k])!==plain(v)))throw new Error("Classification verification failed: "+row.barcode);
}
export async function reconcileWithClients({ptg,sales,checkSession,codes}){
  const result={sales:0,ptg:0,srps:0,review:0,errors:[],scanned:0};
  try {
  await checkSession();
  // One stable scan for the established taxonomy and missing products. No
  // fallback to a different dealer or branch, and no stock/price access.
  const columns="id,branch_id,barcode,brand,category,sub_category,model_description,srp";
  const products=[];
  if(codes){
    for(const batch of slice([...new Set(codes.map(codeKey).filter(Boolean))],100))
      products.push(...await page(first=>sales.client.from("products").select(columns).in("branch_id",sales.branchIds).in("barcode",variants(batch)).eq("active",true).order("id").range(first,first+499)));
  }else products.push(...await page(first=>sales.client.from("products").select(columns).in("branch_id",sales.branchIds).eq("active",true).order("id").range(first,first+499)));
  const taxonomy=codes?await page(first=>sales.client.from("products").select("id,barcode,category,sub_category").eq("branch_id",sales.branchIds[0]).eq("active",true).not("category","is",null).order("id").range(first,first+499)):products;
  let wanted=codes?new Set(codes.map(codeKey).filter(Boolean)):new Set(products.filter(r=>missing(r.brand)||missing(r.category)||missing(r.sub_category)||missingSrp(r.srp)).map(r=>codeKey(r.barcode)).filter(Boolean));
  if(!codes){
    const masterMissing=await page(first=>ptg.from("product_master").select("id,barcode,description,brand,category,sub_category").order("id").range(first,first+499));
    for(const r of masterMissing)if(missing(r.brand)||missing(r.category)||missing(r.sub_category))wanted.add(codeKey(r.barcode));
  }
  wanted.delete("");result.scanned=wanted.size;
  // Subdealer offers are never evidence for shared product metadata.
  // The subdealer importer enforces SUB-series identifiers; exclude all of them.
  const byCode=new Map();
  for(const r of products){const k=codeKey(r.barcode);byCode.set(k,[...(byCode.get(k)??[]),r]);}
  for(const batch of slice([...wanted],100)){
    await checkSession();
    const v=variants(batch);
    const [masters,rawMemos]=await Promise.all([
      page(first=>ptg.from("product_master").select("id,barcode,description,brand,category,sub_category").in("barcode",v).order("id").range(first,first+499)),
      page(first=>ptg.from("memo_products").select("barcode,brand,category,model,price_memos!inner(branch_id,memo_id)").in("barcode",v).is("price_memos.branch_id",null).order("id").range(first,first+499))
    ]);
    const memos=rawMemos.filter(r=>{const parent=Array.isArray(r.price_memos)?r.price_memos[0]:r.price_memos;return parent&&parent.branch_id===null&&!/^SUB/i.test(parent.memo_id);});
    const local= batch.flatMap(c=>byCode.get(c)??[]);
    const plan=planCatalogSync({products:local,masters,memos,taxonomy,selectedCodes:batch});
    result.review+=plan.issues.length;
    // CAS writes only missing classifications; existing values, SRPs, stock,
    // serials and descriptions are never included in the update payload.
    for(const row of plan.sales){
      try{await patch(sales.client,"products",row);result.sales++;}catch(e){result.errors.push(e instanceof Error?e.message:"Sales catalog write failed.");}
    }
    for(const row of plan.ptg){
      try{await patch(ptg,"product_master",row);result.ptg++;}catch(e){result.errors.push(e instanceof Error?e.message:"PTG catalog write failed.");}
    }
    if(local.some(row=>missingSrp(row.srp))){
      const references=await page(first=>ptg.from("product_srp").select("barcode,model_description,srp").in("barcode",v).order("id").range(first,first+499));
      for(const repair of planReferenceSrps(local,references,batch)){
        const matches=local.filter(row=>row.branch_id===repair.branch_id&&row.barcode===repair.barcode);
        if(matches.length!==1)continue;
        const row=matches[0];
        const q=sales.client.from("products").update({srp:repair.srp,updated_at:new Date().toISOString()})
          .eq("id",row.id).eq("branch_id",repair.branch_id).eq("barcode",repair.barcode).eq("model_description",repair.model_description).eq("active",true);
        const {data,error}=await (row.srp===null?q.is("srp",null):q.eq("srp",0)).select("srp");
        if(error||data?.length!==1||Number(data[0].srp)!==repair.srp)result.errors.push("Standard SRP synchronization not confirmed: "+repair.barcode);
        else result.srps++;
      }
    }
  }
  }catch(e){result.errors.push(e instanceof Error?e.message:"Catalog synchronization unavailable.");}
  return result;
}
