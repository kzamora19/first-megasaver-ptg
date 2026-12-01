import {draftKeys,nextDraft,repairDraft} from "./r6-draft-recovery.mjs";
const dbName="branchline-r6-local-drafts-v1";
function requireKey(key){if(!draftKeys.includes(key))throw Error("Unknown local sample editor.");}
function database(){
 return new Promise((resolve,reject)=>{
  let failed=false;
  const request=indexedDB.open(dbName,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains("drafts"))request.result.createObjectStore("drafts");};
  request.onsuccess=()=>{const db=request.result;if(failed){db.close();return;}db.onversionchange=()=>db.close();resolve(db);};
  request.onerror=()=>{failed=true;reject(Error("Local draft storage could not be opened."));};
  request.onblocked=()=>{failed=true;reject(Error("Storage upgrade blocked by another window. Close it and retry."));};
 });
}
export async function readRecord(key){
 requireKey(key);
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readonly"),req=tx.objectStore("drafts").get(key);
  let result;req.onsuccess=()=>{result=req.result;};
  tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(Error("Local draft could not be read."));tx.onabort=()=>reject(Error("Local draft read interrupted."));
 });}finally{db.close();}
}
export async function saveRecord(key,value,expected,validate){
 requireKey(key);
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(key);
  let next,problem=Error("Local draft save failed. Check available storage.");
  req.onsuccess=()=>{
   try{next=nextDraft(req.result,value,expected,validate);store.put(next,key);}
   catch(error){problem=error instanceof Error?error:problem;tx.abort();}
  };
  tx.oncomplete=()=>next?resolve(next):reject(problem);
  tx.onabort=()=>reject(problem);tx.onerror=()=>reject(problem);
 });}finally{db.close();}
}
export async function repairRecord(key,value,validate){
 requireKey(key);
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(key);
  let next,problem=Error("Repair failed. Original storage was preserved; check available space.");
  req.onsuccess=()=>{
   try{
    next=repairDraft(req.result,value,validate);
    // add, not put: a second repair cannot overwrite the first quarantined original.
    const archived=store.add({quarantinedAt:new Date().toISOString(),original:req.result},"quarantine:"+key);
    archived.onerror=()=>{problem=Error("Could not quarantine original history. No repair was committed.");};
    store.put(next,key);
   }catch(error){problem=error instanceof Error?error:problem;tx.abort();}
  };
  tx.oncomplete=()=>next?resolve(next):reject(problem);
  tx.onabort=()=>reject(problem);tx.onerror=()=>reject(problem);
 });}finally{db.close();}
}
