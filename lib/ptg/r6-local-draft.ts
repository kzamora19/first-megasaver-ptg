"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {DraftRecoveryError,inspectDraft,nextDraft,repairDraft,encodeDraftBackup,decodeDraftBackup,MAX_BACKUP_BYTES,type DraftRecord,type DraftRevision} from "./r6-draft-recovery.mjs";

const dbName="branchline-r6-local-drafts-v1";
const enabled=process.env.NEXT_PUBLIC_R6_TEST_MODE==="true";
type Failure="storage"|"conflict"|"damaged"|"invalid";
type Inspection<T>={current?:DraftRevision<T>;previous?:DraftRevision<T>;damaged:boolean};
function database():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  let failed=false;
  const request=indexedDB.open(dbName,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains("drafts"))request.result.createObjectStore("drafts");};
  request.onsuccess=()=>{const db=request.result;if(failed){db.close();return;}db.onversionchange=()=>db.close();resolve(db);};
  request.onerror=()=>{failed=true;reject(Error("Local draft storage could not be opened."));};
  request.onblocked=()=>{failed=true;reject(Error("Storage upgrade blocked by another window. Close it and retry."));};
 });
}
async function readRecord(key:string):Promise<unknown>{
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readonly"),req=tx.objectStore("drafts").get(key);
  let result:unknown;req.onsuccess=()=>{result=req.result;};
  tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(Error("Local draft could not be read."));tx.onabort=()=>reject(Error("Local draft read interrupted."));
 });}finally{db.close();}
}
async function saveRecord<T>(key:string,value:T,expected:number,validate:(v:unknown)=>v is T):Promise<DraftRecord<T>>{
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(key);
  let next:DraftRecord<T>|undefined,problem:Error=Error("Local draft save failed. Check available storage.");
  req.onsuccess=()=>{
   try{next=nextDraft(req.result,value,expected,validate);store.put(next,key);}
   catch(error){problem=error instanceof Error?error:problem;tx.abort();}
  };
  tx.oncomplete=()=>next?resolve(next):reject(problem);
  tx.onabort=()=>reject(problem);tx.onerror=()=>reject(problem);
 });}finally{db.close();}
}
async function repairRecord<T>(key:string,value:T,validate:(v:unknown)=>v is T):Promise<DraftRecord<T>>{
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(key);
  let next:DraftRecord<T>|undefined,problem:Error=Error("Repair failed. Original storage was preserved; check available space.");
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
export function useLocalLabDraft<T>(key:string,snapshot:T,validate:(value:unknown)=>value is T,apply:(value:T)=>void){
 const [ready,setReady]=useState(false),[record,setRecord]=useState<Inspection<T>>({damaged:false}),[status,setStatus]=useState("Checking saved project…"),[saving,setSaving]=useState(false);
 const [failure,setFailure]=useState<Failure|null>(null),[savedSnapshot,setSavedSnapshot]=useState<T|undefined>();
 const [restoreEpoch,setRestoreEpoch]=useState(0),[revisionLabel,setRevisionLabel]=useState(0);
 const skipNext=useRef(false),revision=useRef(0),mounted=useRef(false),pending=useRef(false),blocked=useRef<Failure|null>(null),lastSaved=useRef<T|undefined>(undefined);
 const current=useRef(snapshot);current.current=snapshot;
 const initialSnapshot=useRef(snapshot);
 const validateRef=useRef(validate);validateRef.current=validate;
 const applyRef=useRef(apply);applyRef.current=apply;
 function block(kind:Failure,message:string){blocked.current=kind;setFailure(kind);setStatus(message);}
 function unblock(){blocked.current=null;setFailure(null);}
 function reflect(saved:Inspection<T>){
  setRecord(saved);revision.current=saved.current?.revision??0;setRevisionLabel(revision.current);
 }
 useEffect(()=>{
  let active=true;mounted.current=true;
  if(!enabled)return()=>{mounted.current=false;};
  void readRecord(key).then(raw=>{
   if(!active)return;
   const saved=inspectDraft(raw,validateRef.current);reflect(saved);
   if(saved.damaged){block("damaged","Saved history is damaged. Valid surviving revisions may be restored for recovery; original storage is preserved.");return;}
   setReady(!saved.current);
   setStatus(saved.current?"Saved project found. Restore it or continue with a new draft.":"Local autosave ready.");
  }).catch(e=>{if(active)block("storage",e instanceof Error?e.message:"Storage unavailable.");});
  return()=>{active=false;mounted.current=false;};
 },[key]);
 const dirty=ready?lastSaved.current!==snapshot:initialSnapshot.current!==snapshot;
 const save=useCallback(async(retry=false)=>{
  if(!ready||pending.current||skipNext.current||!enabled)return;
  if(blocked.current&&!(retry&&blocked.current==="storage"))return;
  const value=current.current;
  if(lastSaved.current===value)return;
  if(!validateRef.current(value)){block("invalid","Draft is not valid; previous saved version kept. Correct the draft before retrying.");return;}
  pending.current=true;setSaving(true);
  try{
   const next=await saveRecord(key,value,revision.current,validateRef.current);
   revision.current=next.current.revision;lastSaved.current=value;
   if(mounted.current){reflect(inspectDraft(next,validateRef.current));setSavedSnapshot(value);unblock();setStatus("Saved locally · "+new Date(next.current.savedAt).toLocaleTimeString());}
  }catch(e){if(mounted.current){const kind=e instanceof DraftRecoveryError&&["conflict","damaged","invalid"].includes(e.code)?e.code as Failure:"storage";block(kind,e instanceof Error?e.message:"Local save failed.");}}
  finally{pending.current=false;if(mounted.current)setSaving(false);}
 },[key,ready]);
 useEffect(()=>{
  if(!ready||saving)return;
  if(skipNext.current){skipNext.current=false;lastSaved.current=snapshot;setSavedSnapshot(snapshot);return;}
  if(blocked.current==="invalid"&&validateRef.current(snapshot)){unblock();}
  if(blocked.current||lastSaved.current===snapshot)return;
  const timer=window.setTimeout(()=>void save(),600);
  return()=>window.clearTimeout(timer);
 },[snapshot,ready,saving,save,restoreEpoch]);
 // A committed revision is recoverable after a crash. Never promise that an
 // asynchronous IndexedDB write will finish after a process is terminated.
 useEffect(()=>{
  if(!enabled||!dirty)return;
  const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};
  const flush=()=>{if(document.visibilityState==="hidden"&&!blocked.current)void save();};
  window.addEventListener("beforeunload",warn);document.addEventListener("visibilitychange",flush);
  return()=>{window.removeEventListener("beforeunload",warn);document.removeEventListener("visibilitychange",flush);};
 },[dirty,save,savedSnapshot]);
 async function restore(previous=false){
  if(pending.current||!enabled)return;
  pending.current=true;setSaving(true);
  try{
   const latest=inspectDraft(await readRecord(key),validateRef.current);
   const selected=previous?latest.previous:latest.current;
   if(!selected)throw Error("Saved version is unavailable or invalid.");
   if(dirty&&!window.confirm("Replace current edits with this saved version? Download a recovery copy first if needed."))return;
   reflect(latest);
   skipNext.current=!previous||latest.damaged;
   applyRef.current(selected.value);setRestoreEpoch(n=>n+1);setReady(true);
   if(latest.damaged)block("damaged","Valid surviving revision restored for recovery. Download a copy; damaged original storage was not overwritten.");
   else{unblock();setStatus(previous?"Saved version restored. Autosave enabled.":"Latest saved project restored.");}
  }catch(e){if(mounted.current)setStatus(e instanceof Error?e.message:"Retrieval failed.");}
  finally{pending.current=false;if(mounted.current)setSaving(false);}
 }
 function startNew(){
  if(pending.current||!record.current||ready||blocked.current)return;
  if(!window.confirm("Continue with a new draft? Your last saved version will be kept as the previous revision on the next save."))return;
  setReady(true);setStatus("New draft · autosave enabled.");
 }
 async function retrieveLatest(){await restore(false);}
 async function retry(){
  if(pending.current||!enabled)return;
  if(ready&&blocked.current==="storage"){await save(true);return;}
  if(blocked.current!=="storage")return;
  pending.current=true;setSaving(true);
  try{const latest=inspectDraft(await readRecord(key),validateRef.current);reflect(latest);if(latest.damaged){block("damaged","Saved history is damaged; original storage preserved.");return;}unblock();setReady(!latest.current);setStatus(latest.current?"Saved project found. Restore it or continue with a new draft.":"Local autosave ready.");}
  catch(e){block("storage",e instanceof Error?e.message:"Local storage unavailable.");}
  finally{pending.current=false;setSaving(false);}
 }
 function downloadRecovery(){
  if(!enabled)return;
  try{const encoded=encodeDraftBackup(key,current.current,validateRef.current),url=URL.createObjectURL(new Blob([encoded],{type:"application/json"})),a=document.createElement("a");a.href=url;a.download="R6-SAMPLE-"+key+"-recovery.json";a.click();window.setTimeout(()=>URL.revokeObjectURL(url),2000);setStatus("Recovery copy download requested. Check Downloads; local save status is unchanged.");}
  catch(e){setStatus(e instanceof Error?e.message:"Recovery copy failed.");}
 }
 async function importRecovery(file?:File){
  if(!file||!enabled||pending.current)return;
  pending.current=true;setSaving(true);
  try{
   if(file.size>MAX_BACKUP_BYTES)throw Error("Recovery copy exceeds the 96 MB limit.");
   const value=decodeDraftBackup(key,await file.text(),validateRef.current);
   const latest=inspectDraft(await readRecord(key),validateRef.current);
   if(latest.damaged){
    if(!window.confirm("Repair damaged sample history using this validated recovery copy? The original damaged record will be quarantined atomically. Existing quarantine is never overwritten."))return;
    const repaired=await repairRecord(key,value,validateRef.current);
    reflect(inspectDraft(repaired,validateRef.current));unblock();skipNext.current=true;applyRef.current(value);setRestoreEpoch(n=>n+1);setReady(true);setStatus("Recovery copy restored and committed. Original damaged history is quarantined.");
    return;
   }
   if(!window.confirm("Open this recovery copy? The current saved revision will be retained as the previous version after autosave."))return;
   reflect(latest);unblock();skipNext.current=false;applyRef.current(value);setRestoreEpoch(n=>n+1);setReady(true);setStatus("Recovery copy opened. Autosave enabled.");
  }catch(e){setStatus(e instanceof Error?e.message:"Recovery copy could not be opened.");}
  finally{pending.current=false;setSaving(false);}
 }
 return {ready,status,saving,dirty,failure,revision:revisionLabel,hasCurrent:!!record.current,hasPrevious:!!record.previous,restore,startNew,save,retrieveLatest,retry,downloadRecovery,importRecovery};
}
export function isLocalDraftImage(value:unknown):value is string {
 return typeof value==="string"&&value.length<=24*1024*1024&&(!value||/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value));
}
