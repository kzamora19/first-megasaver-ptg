const { chromium }=require("playwright");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
(async()=>{
 const browser=await chromium.launch();
 try{
  const ctx=await browser.newContext({serviceWorkers:"block",acceptDownloads:true});
  await ctx.route("**/*",r=>new URL(r.request().url()).origin==="http://127.0.0.1:4173"?r.continue():r.abort());
  const url="http://127.0.0.1:4173/first-megasaver-ptg/studios/local-demo/?studio=megaframe";
  async function open(){const p=await ctx.newPage();p.on("dialog",d=>d.accept());await p.goto(url);return p;}
  const a=await open(),region=p=>p.getByRole("region",{name:"Local project recovery"}),title=p=>p.getByLabel("Title",{exact:true});
  async function stored(p,key="megaframe",value,write=false){
   return p.evaluate(({key,value,write})=>new Promise((resolve,reject)=>{
    const req=indexedDB.open("branchline-r6-local-drafts-v1",1);
    req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction("drafts",write?"readwrite":"readonly"),store=tx.objectStore("drafts"),q=write?store.put(value,key):store.get(key);let result;
     q.onsuccess=()=>{result=q.result;};tx.oncomplete=()=>{db.close();resolve(result);};tx.onabort=()=>{db.close();reject(tx.error);};tx.onerror=()=>{db.close();reject(tx.error);};};
   }),{key,value,write});
  }
  async function commit(p,value){
   await p.waitForFunction(async expected=>{const root=document.querySelector('[aria-label="Local project recovery"]');if(root?.dataset.r6Dirty!=="false"||root?.dataset.r6Pending!=="false"||root?.dataset.r6Failure)return false;return new Promise(resolve=>{const req=indexedDB.open("branchline-r6-local-drafts-v1",1);req.onerror=()=>resolve(false);req.onsuccess=()=>{const db=req.result,tx=db.transaction("drafts","readonly"),q=tx.objectStore("drafts").get("megaframe");let match=false;q.onsuccess=()=>{match=q.result?.current?.value?.title===expected;};tx.oncomplete=()=>{db.close();resolve(match);};tx.onabort=()=>{db.close();resolve(false);};};});},value,{timeout:15000});
   assert.equal(await title(p).inputValue(),value);
  }
  await region(a).getByText(/Local autosave ready|Saved locally/).waitFor();
  await title(a).fill("Original recovery sample");await commit(a,"Original recovery sample");
  const b=await open();
  await region(b).getByText(/Saved project found/).waitFor();await region(b).getByRole("button",{name:"Restore saved draft",exact:true}).click();
  await commit(b,"Original recovery sample");
  await ctx.setOffline(true);
  await title(a).fill("Offline winner");await commit(a,"Offline winner");
  await title(b).fill("Conflicting unsaved edit");
  await b.waitForFunction(()=>document.querySelector('[aria-label="Local project recovery"]')?.dataset.r6Failure==="conflict");
  assert.equal(await title(b).inputValue(),"Conflicting unsaved edit");
  assert.equal((await stored(a)).current.value.title,"Offline winner");
  const pending=b.waitForEvent("download");await region(b).getByRole("button",{name:"Download recovery copy"}).click();
  const dl=await pending,backup=await fs.readFile(await dl.path());
  assert.equal(JSON.parse(backup.toString()).value.title,"Conflicting unsaved edit");
  await ctx.setOffline(false);
  await region(a).getByLabel("Open recovery copy").setInputFiles({name:"recovery.json",mimeType:"application/json",buffer:backup});
  await commit(a,"Conflicting unsaved edit");
  assert.equal((await stored(a)).previous.value.title,"Offline winner");
  await b.close();await a.reload();await region(a).getByText(/Saved project found/).waitFor();
  await region(a).getByRole("button",{name:"Restore saved draft",exact:true}).click();await commit(a,"Conflicting unsaved edit");
  const original=await stored(a),corrupt={...original,current:{...original.current,value:{title:5}}};
  await stored(a,"megaframe",corrupt,true);
  await a.reload();await a.waitForFunction(()=>document.querySelector('[aria-label="Local project recovery"]')?.dataset.r6Failure==="damaged");
  await region(a).getByRole("button",{name:"Restore previous version",exact:true}).click();
  await a.waitForFunction(()=>Array.from(document.querySelectorAll("label")).some(l=>l.textContent.trim()==="Title"&&l.querySelector("input")?.value==="Offline winner"));
  assert.deepEqual(await stored(a),corrupt);
  await region(a).getByLabel("Open recovery copy").setInputFiles({name:"recovery.json",mimeType:"application/json",buffer:backup});
  await commit(a,"Conflicting unsaved edit");
  const repaired=await stored(a),quarantine=await stored(a,"quarantine:megaframe");
  assert.ok(repaired.current.revision>original.current.revision);
  assert.notEqual(repaired.current.token,original.current.token);
  assert.deepEqual(quarantine.original,corrupt);
  assert.equal(await stored(a,"megaflyer"),undefined);
  console.log("PASS: real editor offline commit, stale writer protection, unsaved backup import, reload and atomic damaged-history quarantine.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
