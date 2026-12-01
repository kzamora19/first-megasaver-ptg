const assert=require("node:assert/strict");
const {setTimeout:delay}=require("node:timers/promises");
// A Promise is itself truthy; do not return an async IndexedDB predicate to
// waitForFunction. Await each read in Node and require an actual true match.
async function pollStored(page,key,value,{committed=false,timeout=15000}={}){
 const deadline=Date.now()+timeout;let observed;
 do{
  observed=await page.evaluate(({key})=>new Promise(resolve=>{
   const el=document.querySelector('[aria-label="Local project recovery"]');
   const ui=el?{revision:Number(el.dataset.r6Revision||0),dirty:el.dataset.r6Dirty,pending:el.dataset.r6Pending,failure:el.dataset.r6Failure,status:el.querySelector('[role="status"]')?.textContent}:null;
   const req=indexedDB.open("branchline-r6-local-drafts-v1",1);
   req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("drafts"))req.result.createObjectStore("drafts");};
   req.onerror=()=>resolve({ui,stored:null});
   req.onsuccess=()=>{const db=req.result,tx=db.transaction("drafts","readonly"),q=tx.objectStore("drafts").get(key);let stored=null;
    q.onsuccess=()=>{const r=q.result?.current;stored=r?{revision:r.revision,value:r.value?.title??r.value?.description}:null;};
    tx.oncomplete=()=>{db.close();resolve({ui,stored});};tx.onabort=()=>{db.close();resolve({ui,stored:null});};
   };
  }),{key});
  if(observed?.stored?.value===value&&(!committed||(observed.ui?.dirty==="false"&&observed.ui?.pending==="false"&&!observed.ui?.failure&&observed.ui?.revision===observed.stored.revision)))return observed;
  await delay(75);
 }while(Date.now()<deadline);
 assert.fail("Draft commit/read did not match expected sample value: "+JSON.stringify({key,expected:value,observed}));
}
module.exports={pollStored};