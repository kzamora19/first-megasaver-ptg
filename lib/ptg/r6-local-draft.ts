"use client";
import {useCallback,useEffect,useRef,useState} from "react";

type Revision<T>={version:1;revision:number;savedAt:string;value:T};
type DraftRecord<T>={current:Revision<T>;previous?:Revision<T>};
const dbName="branchline-r6-local-drafts-v1";
function database():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(dbName,1);
  request.onupgradeneeded=()=>request.result.createObjectStore("drafts");
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(Error("Local draft storage could not be opened."));
 });
}
async function readRecord<T>(key:string):Promise<DraftRecord<T>|undefined>{
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readonly"),req=tx.objectStore("drafts").get(key);
  let result:DraftRecord<T>|undefined;
  req.onsuccess=()=>{result=req.result as DraftRecord<T>|undefined;};
  tx.oncomplete=()=>resolve(result);
  req.onerror=()=>reject(Error("Local draft could not be read."));
  tx.onabort=()=>reject(Error("Local draft read interrupted."));
 });}finally{db.close();}
}
async function saveRecord<T>(key:string,value:T,expected:number):Promise<DraftRecord<T>>{
 // Keep current and one previous version atomically; never overwrite an unseen revision.
 const db=await database();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(key);
  let next:DraftRecord<T>|undefined,problem="Local draft save failed. Check available storage.";
  req.onsuccess=()=>{
   const prior=req.result as DraftRecord<T>|undefined;
   if((prior?.current.revision??0)!==expected){problem="A newer draft exists in another window. Retrieve it before saving.";tx.abort();return;}
   next={current:{version:1,revision:expected+1,savedAt:new Date().toISOString(),value},previous:prior?.current};
   store.put(next,key);
  };
  tx.oncomplete=()=>next?resolve(next):reject(Error(problem));
  tx.onabort=()=>reject(Error(problem));
  tx.onerror=()=>reject(Error(problem));
 });}finally{db.close();}
}
export function useLocalLabDraft<T>(key:string,snapshot:T,validate:(value:unknown)=>value is T,apply:(value:T)=>void){
 const [ready,setReady]=useState(false),[record,setRecord]=useState<DraftRecord<T>>(),[status,setStatus]=useState("Checking saved project…"),[saving,setSaving]=useState(false);
 const skipNext=useRef(false);
 const [restoreEpoch,setRestoreEpoch]=useState(0);
 const revision=useRef(0),mounted=useRef(false),pending=useRef(false),blocked=useRef(false),lastSaved=useRef<T|undefined>(undefined);
 const current=useRef(snapshot);current.current=snapshot;
 const validateRef=useRef(validate);validateRef.current=validate;
 const applyRef=useRef(apply);applyRef.current=apply;
 useEffect(()=>{
  let active=true;mounted.current=true;
  if(process.env.NEXT_PUBLIC_R6_TEST_MODE!=="true")return()=>{mounted.current=false;};
  void readRecord<T>(key).then(saved=>{
   if(!active)return;
   if(saved&&(!Number.isSafeInteger(saved.current?.revision)||saved.current.revision<1||saved.current.version!==1||!validateRef.current(saved.current.value)))throw Error("Saved project could not be validated; existing data was not overwritten.");
   revision.current=saved?.current.revision??0;setRecord(saved);setReady(!saved);
   setStatus(saved?"Saved project found. Restore it or continue with a new draft.":"Local autosave ready.");
  }).catch(e=>{if(active){blocked.current=true;setStatus(e instanceof Error?e.message:"Storage unavailable.");}});
  return()=>{active=false;mounted.current=false;};
 },[key]);
 const save=useCallback(async()=>{
  if(!ready||pending.current||blocked.current||process.env.NEXT_PUBLIC_R6_TEST_MODE!=="true")return;
  const value=current.current;
  if(lastSaved.current===value)return;
  if(!validateRef.current(value)){setStatus("Draft is not valid; previous saved version kept.");return;}
  pending.current=true;setSaving(true);
  try{
   const next=await saveRecord(key,value,revision.current);
   revision.current=next.current.revision;lastSaved.current=value;
   if(mounted.current){setRecord(next);setStatus("Saved locally · "+new Date(next.current.savedAt).toLocaleTimeString());}
  }catch(e){if(mounted.current){blocked.current=true;setStatus(e instanceof Error?e.message:"Local save failed.");}}
  finally{pending.current=false;if(mounted.current)setSaving(false);}
 },[key,ready]);
 useEffect(()=>{
  if(!ready||saving||blocked.current)return;
  if(skipNext.current){skipNext.current=false;lastSaved.current=snapshot;return;}
  if(lastSaved.current===snapshot)return;
  const timer=window.setTimeout(()=>void save(),600);
  return()=>window.clearTimeout(timer);
 },[snapshot,ready,saving,save,restoreEpoch]);
 function restore(previous=false){
  if(!previous){void retrieveLatest();return;}
  if(pending.current)return;
  const selected=previous?record?.previous:record?.current;
  if(!selected||selected.version!==1||!validateRef.current(selected.value)){setStatus("Saved version is unavailable or invalid.");return;}
  if(ready&&!window.confirm("Replace the current edits with this saved version?"))return;
  skipNext.current=!previous;applyRef.current(selected.value);setRestoreEpoch(n=>n+1);blocked.current=false;setReady(true);setStatus("Saved version restored. Autosave enabled.");
 }
 function startNew(){
  if(pending.current||!record||ready)return;
  if(!window.confirm("Continue with a new draft? Your last saved version will be kept as the previous revision on the next save."))return;
  setReady(true);setStatus("New draft · autosave enabled.");
 }
 async function retrieveLatest(){
  if(pending.current)return;
  try{
   const latest=await readRecord<T>(key);
   if(!latest||!Number.isSafeInteger(latest.current?.revision)||latest.current.revision<1||latest.current.version!==1||!validateRef.current(latest.current.value))throw Error("No valid saved project found.");
   if(ready&&!window.confirm("Replace current edits with the latest saved project?"))return;
   revision.current=latest.current.revision;setRecord(latest);skipNext.current=true;applyRef.current(latest.current.value);setRestoreEpoch(n=>n+1);blocked.current=false;setReady(true);setStatus("Latest saved project restored.");
  }catch(e){setStatus(e instanceof Error?e.message:"Retrieval failed.");}
 }
 return {ready,status,saving,hasCurrent:!!record?.current,hasPrevious:!!record?.previous,restore,startNew,save,retrieveLatest};
}

export function isLocalDraftImage(value:unknown):value is string {
 return typeof value==="string"&&value.length<=24*1024*1024&&(!value||/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value));
}
