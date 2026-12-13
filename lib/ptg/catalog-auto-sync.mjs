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
