import assert from "node:assert/strict";
import {randomBytes,webcrypto} from "node:crypto";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
const {subtle}=webcrypto;
const api=process.env.SUPABASE_URL,adminKey=process.env.SUPABASE_SERVICE_ROLE_KEY,publicKey=process.env.SUPABASE_ANON_KEY;
const edge="http://127.0.0.1:8000",authEdge="http://127.0.0.1:8001",productEdge="http://127.0.0.1:8002",issuer="https://qa-branchline.invalid",gateway=process.env.PTG_STUDIO_GATEWAY_SECRET;
assert.equal(new URL(api).hostname,"127.0.0.1");
assert.ok(adminKey&&publicKey&&gateway);
const b64=b=>Buffer.from(b).toString("base64url");
const bytes=s=>Buffer.from(s,"base64url");
const enc=s=>new TextEncoder().encode(s);
async function request(url,{method="POST",headers={},body}={}){
 const r=await fetch(url,{method,headers:{"content-type":"application/json",...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const data=await r.json().catch(()=>null);
 return {status:r.status,data};
}
function ok(r,name){assert.ok(r.status>=200&&r.status<300,name+" HTTP "+r.status);return r.data;}
const serviceHeaders={apikey:adminKey,authorization:"Bearer "+adminKey,prefer:"return=representation"};
async function insert(table,data){return ok(await request(api+"/rest/v1/"+table,{headers:serviceHeaders,body:data}),"Fixture "+table)[0];}
const branch=await insert("branches",{branch_code:"QA",branch_name:"Synthetic QA branch"}),otherBranch=await insert("branches",{branch_code:"QB",branch_name:"Synthetic QA other branch"});
async function createUser(assignedBranch=branch){
 const suffix=randomBytes(12).toString("hex"),email="qa-"+suffix+"@example.invalid",username="QA-"+suffix.toUpperCase(),password=randomBytes(32).toString("base64url")+"!1A";
 const u=ok(await request(api+"/auth/v1/admin/users",{headers:serviceHeaders,body:{email,password,email_confirm:true}}),"Create synthetic Auth user");
 await insert("user_profiles",{id:u.id,role_key:"BRANCH_ADMIN",legacy_role:"BRANCH MANAGER",display_name:"Synthetic recovery tester",branch_id:assignedBranch.id});
 ok(await request(api+"/rest/v1/rpc/qa_seed_login",{headers:serviceHeaders,body:{p_actor:u.id,p_branch:assignedBranch.id,p_username:username,p_email:email}}),"Synthetic identity provisioning");
 return {id:u.id,email,username,password,branch:assignedBranch.branch_code};
}
async function signIn(user){
 const login=ok(await request(authEdge,{headers:{origin:issuer,apikey:publicKey},body:{action:"login",username:user.username,password:user.password,branchCode:user.branch,rememberMe:false}}),"Actual official PTG login");
 assert.equal(login.ok,true);assert.equal(login.account.branchCode,user.branch);assert.ok(login.appSessionId&&login.authSession.accessToken);
 const session={id:login.appSessionId,token:login.authSession.accessToken};
 const active=ok(await request(authEdge,{headers:sessionHeaders(session),body:{action:"session"}}),"Official PTG session");
 assert.equal(active.account.username,user.username);
 return session;
}
function sessionHeaders(session){return {origin:issuer,apikey:publicKey,authorization:"Bearer "+session.token,"x-ptg-session-id":session.id};}
async function action(body,headers={}){return request(edge,{body,headers});}
async function openStudio(user,studio){
 const session=await signIn(user);
 const launchHeaders={origin:issuer,authorization:"Bearer "+session.token,"x-ptg-session-id":session.id};
 const issue=ok(await action({action:"issue",studio},launchHeaders),"Authenticated Studio ticket");
 const key=await subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
 const publicJwk=await subtle.exportKey("jwk",key.publicKey);
 const body={action:"exchange",studio,ticket:issue.ticket,publicKey:publicJwk};
 assert.equal((await action(body)).status,403,"Gateway authentication required");
 const exchange=ok(await action(body,{"x-ptg-studio-secret":gateway}),"Studio proof exchange");
 assert.equal((await action(body,{"x-ptg-studio-secret":gateway})).status,403,"Ticket is one-use");
 return {studio,session,key: key.privateKey,...exchange};
}
async function signedBody(device,fields){
 const {studio,sessionId,challenge}=device;
 const signature=b64(await subtle.sign({name:"ECDSA",hash:"SHA-256"},device.key,enc("ptg-studio-v1|"+studio+"|"+sessionId+"|"+challenge)));
 return {action:"cloud",studio,sessionId,challenge,signature,...fields};
}
async function cloud(device,fields){
 const body=await signedBody(device,fields);
 const response=ok(await action(body,{"x-ptg-studio-secret":gateway}),"Signed cloud request");
 assert.ok(response.challenge&&response.challenge!==device.challenge);
 device.challenge=response.challenge;
 assert.equal((await action(body,{"x-ptg-studio-secret":gateway})).status,403,"Signed challenge is one-use");
 return response.cloud;
}
// Use the actual candidate browser vault implementations and independent
// browser contexts, not a substitute AES implementation or simulated Auth.
const server=createServer((req,res)=>{res.writeHead(200,{"Content-Type":"text/html"});res.end("<!doctype html><title>Disposable recovery test</title>");});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser=await chromium.launch({headless:true});
const origin="http://127.0.0.1:"+server.address().port;
async function browserVault(device,baseline=false){
 const context=await browser.newContext({serviceWorkers:"block"});
 await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const page=await context.newPage();await page.goto(origin);
 await page.addScriptTag({path:baseline?join(process.cwd(),"qa-studio-sources","baseline-"+device.studio,device.studio==="flyer"?"site/studio/draft-vault.js":"studio/draft-vault.js"):fileURLToPath(new URL("./vault-"+device.studio+".js",import.meta.url))});
 await page.evaluate(({scope,key,studio})=>{
  const module=studio==="megaframe"?window.MEGAFRAME_LOCAL_DRAFT_VAULT:window.MEGAFLYER_LOCAL_DRAFT_VAULT;
  window.qaVault=module.session(scope,key);
 },{scope:device.draftScope,key:device.draftKey,studio:device.studio});
 return page;
}
function makeDoc(studio,recordKey,revision){
 if(studio==="megaframe") return {format:"MegaFrameProjectV1",id:recordKey,name:"Synthetic draft",savedAt:revision,photoCount:0,payload:{format:"MegaFrameDraftV1",photos:[],caption:"Synthetic recovery caption",layers:[{x:12,y:30}],revision}};
 return {format:"MegaFlyerSyntheticQA",caption:"Synthetic draft",layers:[{x:12,y:30}],revision};
}
async function writeVault(page,studio,recordKey,doc){
 return page.evaluate(async({studio,recordKey,doc})=>{
  const v=window.qaVault;
  if(studio==="megaframe"){await v["project-write"](doc);return v["cloud-export"](recordKey);}
  await v.write(recordKey,doc);return v.cloudExport(recordKey);
 },{studio,recordKey,doc});
}
async function readVault(page,studio,recordKey){
 return page.evaluate(({studio,recordKey})=>studio==="megaframe"?window.qaVault["project-read"](recordKey):window.qaVault.read(recordKey),{studio,recordKey});
}
async function restoreVault(page,studio,recordKey,record){
 await page.evaluate(async({studio,recordKey,record})=>{
  const v=window.qaVault;
  if(studio==="megaframe")await v["cloud-import"](recordKey,record);
  else await v.cloudImport(recordKey,record);
 },{studio,recordKey,record});
 return readVault(page,studio,recordKey);
}

// Full candidate editor HTML, built privately in the runner, connected to the
// actual encrypted parent vault via its own injected MessagePort protocol.
// This deliberately uses a test parent rather than pretending to exercise
// the hosted delivery endpoint. The Auth and cloud RPCs above remain real.
async function mountEditor(page,studio,baseline=false){
 const html=readFileSync(join(process.env.RUNNER_TEMP,(baseline?"qa-baseline-":"qa-")+studio,"private","studio.html"),"utf8");
 await page.evaluate(({html,studio})=>{
  document.querySelector("#qa-protected-editor")?.remove();
  const iframe=document.createElement("iframe");
  iframe.id="qa-protected-editor";iframe.sandbox="allow-scripts allow-downloads allow-modals";iframe.width="1400";iframe.height="900";
  iframe.addEventListener("load",()=>{
   const channel=new MessageChannel(),vault=window.qaVault;
   const allowed=studio==="megaframe"?["read","write","delete","project-list","project-read","project-write","project-delete","template-list","template-write","template-delete"]:["read","write","delete"];
   channel.port1.onmessage=async({data})=>{
    if(!data||!Number.isSafeInteger(data.id))return;
    try{
     if(!allowed.includes(data.action))throw Error("Denied QA bridge operation");
     const value=studio==="megaframe"?await vault[data.action](data.record):await vault[data.action](data.key,data.record);
     channel.port1.postMessage({id:data.id,ok:true,value});
    }catch{channel.port1.postMessage({id:data.id,ok:false});}
   };
   channel.port1.start();
   iframe.contentWindow.postMessage({kind:studio==="megaframe"?"megaframe-private-draft-port":"megaflyer-private-storage-port"},"*",[channel.port2]);
  },{once:true});
  iframe.srcdoc=html;document.body.append(iframe);
 },{html,studio});
 const locator=page.locator("#qa-protected-editor");
 assert.equal(await locator.getAttribute("sandbox"),"allow-scripts allow-downloads allow-modals");
 const element=await locator.elementHandle();
 const frame=await element.contentFrame();
 assert.ok(frame);
 await frame.waitForFunction(studio=>studio==="megaframe"?
  typeof serializeDraft==="function"&&typeof restoreLocalDraft==="function"&&!!serializeDraft()&&!!window.__MEGAFRAME_PRIVATE_DRAFT__:
  typeof save==="function"&&typeof state==="object"&&!!database&&!!window.__MEGAFLYER_PRIVATE_DB__,studio,{timeout:45000});
 assert.equal(await frame.evaluate(()=>{try{void parent.document.body;return false;}catch{return true;}}),true,"Editor must remain opaque-origin");
 return frame;
}
async function waitForDraft(page,studio,key,predicate){
 for(let i=0;i<100;i++){
  const value=await readVault(page,studio,key);
  if(value&&predicate(value))return value;
  await delay(150);
 }
 throw Error("Actual editor save did not reach encrypted vault");
}
async function fullEditorRecovery(studio){
 const user=await createUser(),one=await openStudio(user,studio),two=await openStudio(user,studio);
 const key=studio==="megaframe"?"project_qa_full_editor":"p:current";
 const p1=await browserVault(one),p2=await browserVault(two);
 const editor=await mountEditor(p1,studio),marker="QA full protected editor "+studio;
 if(studio==="megaframe"){
  await editor.evaluate(async({key,marker})=>{
   // Use the real editor serializer and actual injected named-project bridge.
   document.getElementById("prefix").value=marker;
   const payload=serializeDraft();
   await projectWrite({format:"MegaFrameProjectV1",id:key,name:marker,savedAt:Date.now(),photoCount:payload.photos.length,payload});
  },{key,marker});
 }else{
  await editor.evaluate(marker=>{state.campaign.title=marker;save();},marker);
 }
 const stored=await waitForDraft(p1,studio,key,v=>studio==="megaframe"?v.payload?.prefix===marker:v.campaign?.title===marker);
 const sealed=await p1.evaluate(({studio,key})=>studio==="megaframe"?window.qaVault["cloud-export"](key):window.qaVault.cloudExport(key),{studio,key});
 assert.deepEqual(await cloud(one,{operation:"write",recordKey:key,...sealed,expectedVersion:0}),{status:"ok",version:1});
 assert.equal(await readVault(p2,studio,key),null);
 const downloaded=await cloud(two,{operation:"read",recordKey:key});
 assert.equal(downloaded.status,"ok");
 assert.deepEqual(await restoreVault(p2,studio,key,downloaded.record),stored);
 const restored=await mountEditor(p2,studio);
 if(studio==="megaframe"){
  const value=await restored.evaluate(async key=>{
   const record=await projectRead(key);
   await restoreLocalDraft(record.payload);
   return serializeDraft().prefix;
  },key);
  assert.equal(value,marker);
 }else{
  await restored.waitForFunction(marker=>state.campaign.title===marker,marker,{timeout:30000});
 }
 // Read the exact same newer cloud record using the pinned pre-release vault
 // and reconstructed pre-release editor, in a fresh isolated context.
 const legacy=await openStudio(user,studio),legacyPage=await browserVault(legacy,true);
 const legacyCopy=await cloud(legacy,{operation:"read",recordKey:key});
 assert.equal(legacyCopy.status,"ok");
 assert.deepEqual(legacyCopy.record,downloaded.record,"Cutback must not modify cloud ciphertext");
 assert.deepEqual(await restoreVault(legacyPage,studio,key,legacyCopy.record),stored,"Old vault must recover complete new-format record");
 const oldEditor=await mountEditor(legacyPage,studio,true);
 if(studio==="megaframe"){
  assert.equal(await oldEditor.evaluate(async key=>{const record=await projectRead(key);await restoreLocalDraft(record.payload);return serializeDraft().prefix;},key),marker);
 }else{
  await oldEditor.waitForFunction(marker=>state.campaign.title===marker,marker,{timeout:30000});
 }
 const afterLegacy=await cloud(two,{operation:"read",recordKey:key});
 assert.deepEqual(afterLegacy.record,downloaded.record,"Legacy editor must not overwrite authoritative cloud copy");
 await legacyPage.context().close();
 console.log("PASS: "+studio+" full private editor package, actual editor state, opaque MessagePort, encrypted cross-session restoration and pinned baseline cutback read.");
 await p1.context().close();await p2.context().close();
}


// Actual launcher, actual signing key and cloud controls, actual private editor
// in a separate Chromium context. Only the network delivery relay is synthetic:
// it forwards to the real isolated proof gateway, never to a hosted endpoint.
async function launcherRecovery(studio){
 const source=join(process.cwd(),"qa-studio-sources",studio,studio==="flyer"?"site/studio":"studio");
 const bundle=readFileSync(join(process.env.RUNNER_TEMP,"qa-"+studio,"private","studio.html"),"utf8");
 const digest=Array.from(new Uint8Array(await subtle.digest("SHA-256",enc(bundle))),v=>v.toString(16).padStart(2,"0")).join("");
 const endpoint="https://qa-delivery.supabase.co/functions/v1/"+(studio==="megaframe"?"megaframe":"flyer")+"-editor-delivery";
 const user=await createUser();
 const key=studio==="megaframe"?"project_qa_launcher":"p:current",marker="QA launcher recovery "+studio;
 const shell='<!doctype html><meta charset="utf-8"><div id="status"></div><details id="workspace-account" hidden><summary><strong></strong><small></small></summary></details><section id="cloudPanel" hidden><button id="cloudRefresh">Refresh</button><select id="cloudLocalProject"></select><button id="cloudBackup">Backup</button><select id="cloudRemoteProject"></select><button id="cloudRestore">Restore</button><output id="cloudMessage"></output></section><div id="mount"></div>';
 async function launch(context,{tamper=false,session=null}={}){
  const current=session||await signIn(user);
  const issue=ok(await action({action:"issue",studio},sessionHeaders(current)),"Real PTG launch ticket");
  const page=await context.newPage();
  page.on("dialog",d=>d.accept());
  await page.route("**/*",async route=>{
   const url=route.request().url();
   if(url.startsWith(origin+"/qa-launcher"))return route.fulfill({contentType:"text/html",body:shell});
   // The complete Flyer editor requests protected permissions at startup.
   // The operation service is outside this fixture; consume a real signed
   // proof and return explicitly denied synthetic permissions, not a network
   // failure that correctly locks the launcher.
   if(studio==="flyer"&&(url===endpoint.replace(/flyer-editor-delivery$/,"flyer-studio-operations")||url==="https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-product-photos")&&route.request().method()==="POST"){
    const payload=route.request().postDataJSON();
    const proof=payload.studioProof;
    const reply=await action({action:"prove",studio,...proof},{"x-ptg-studio-secret":gateway});
    const d=reply.data;
    const data=reply.status===200?{ok:false,error:"QA fixture: protected operations are not enabled",studioProof:{sessionId:d.sessionId,challenge:d.challenge,expiresAt:d.expiresAt}}:d;
    return route.fulfill({status:reply.status===200?403:reply.status,contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*","Cache-Control":"no-store"},body:JSON.stringify(data)});
   }
   if(url===endpoint&&route.request().method()==="POST"){
    const payload=route.request().postDataJSON(),a=payload.action;
    const fields={...payload,action:a==="load"?"exchange":a==="check"?"prove":a,studio};
    const reply=await action(fields,{"x-ptg-studio-secret":gateway});
    let data=reply.data;
    if(reply.status===200&&a==="load")data={ok:true,html:tamper?bundle+"<!-- tampered -->":bundle,sha256:digest,expiresAt:data.expiresAt,sessionId:data.sessionId,challenge:data.challenge,draftScope:data.draftScope,draftKey:data.draftKey,workspaceIdentity:data.workspaceIdentity};
    return route.fulfill({status:reply.status,contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*","Cache-Control":"no-store"},body:JSON.stringify(data)});
   }
   if((url===endpoint||studio==="flyer"&&(url===endpoint.replace(/flyer-editor-delivery$/,"flyer-studio-operations")||url==="https://tzklsscoiwnmeantcefw.supabase.co/functions/v1/flyer-product-photos"))&&route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST,OPTIONS","Access-Control-Allow-Headers":"content-type,apikey"}});
   return route.abort();
  });
  await page.goto(origin+"/qa-launcher#ptg_studio_ticket="+issue.ticket);
  await page.evaluate(({studio,endpoint})=>{
   const cfg={endpoint,publishableKey:"local-fixture",checkIntervalMs:700};
   if(studio==="megaframe")window.MEGAFRAME_STUDIO_PRIVATE_CONFIG=cfg;else window.STUDIO_ACCESS_CONFIG=cfg;
  },{studio,endpoint});
  await page.addScriptTag({path:join(source,"draft-vault.js")});
  await page.addScriptTag({path:join(source,"device-layout.js")});
  await page.addScriptTag({path:join(source,"launch.js")});
  if(tamper){
   await page.waitForFunction(()=>document.getElementById("status").textContent.includes("Could not verify"));
   assert.equal(await page.locator("#studio-editor-frame").count(),0,"Tampered package must never mount");
   await page.close();return null;
  }
  const frameLocator=page.locator("#studio-editor-frame");
  await frameLocator.waitFor({timeout:45000});
  assert.equal(await page.evaluate(()=>location.hash),"","Launcher strips one-time ticket");
  const sandbox=await frameLocator.getAttribute("sandbox");assert.ok(sandbox.includes("allow-scripts")&&!sandbox.includes("allow-same-origin"));
  let frame=null;
  for(let i=0;i<200&&!frame;i++){
   if(!await frameLocator.count())throw Error("Launcher closed during startup: "+await page.locator("#status").textContent());
   const handle=await frameLocator.elementHandle({timeout:2000});
   frame=await handle.contentFrame();
   if(!frame)await delay(100);
  }
  assert.ok(frame,"Protected iframe must attach to the browser frame tree");
  await frame.waitForFunction(studio=>studio==="megaframe"?typeof serializeDraft==="function"&&!!serializeDraft():typeof state==="object"&&!!database,studio,{timeout:45000});
  return {page,frame,session:current};
 }
 const c1=await browser.newContext({serviceWorkers:"block"}),c2=await browser.newContext({serviceWorkers:"block"}),bad=await browser.newContext({serviceWorkers:"block"});
 try{
  await launch(bad,{tamper:true});
  const first=await launch(c1);
  if(studio==="megaframe"){
   await first.frame.evaluate(async({key,marker})=>{
    document.getElementById("prefix").value=marker;
    const payload=serializeDraft();
    await projectWrite({format:"MegaFrameProjectV1",id:key,name:marker,savedAt:Date.now(),photoCount:payload.photos.length,payload});
   },{key,marker});
   await first.page.locator("#cloudRefresh").click();
   await first.page.waitForFunction(key=>Array.from(document.querySelector("#cloudLocalProject").options).some(o=>o.value===key),key);
   await first.page.locator("#cloudLocalProject").selectOption(key);
  }else{
   await first.frame.evaluate(async marker=>{
    state.campaign.title=marker;save();
    await window.__MEGAFLYER_PRIVATE_DB__.request("write","p:current",state);
   },marker);
  }
  await first.page.locator("#cloudBackup").click();
  await first.page.waitForFunction(()=>/Encrypted (backup|cloud project) saved/.test(document.getElementById("cloudMessage").textContent),undefined,{timeout:30000});
  let second=await launch(c2);
  if(studio==="megaframe"){
   await second.page.locator("#cloudRefresh").click();
   await second.page.waitForFunction(key=>Array.from(document.querySelector("#cloudRemoteProject").options).some(o=>o.value===key),key);
   await second.page.locator("#cloudRemoteProject").selectOption(key);
  }
  await second.page.locator("#cloudRestore").click();
  await second.page.waitForFunction(()=>document.getElementById("cloudMessage").textContent.includes("Encrypted project retrieved"),undefined,{timeout:30000});
  if(studio==="megaframe"){
   assert.equal(await second.frame.evaluate(async key=>{const record=await projectRead(key);await restoreLocalDraft(record.payload);return serializeDraft().prefix;},key),marker);
  }else{
   await second.page.close();
   second=await launch(c2);
   await second.frame.waitForFunction(marker=>state.campaign.title===marker,marker,{timeout:30000});
  }
  ok(await request(authEdge,{headers:sessionHeaders(first.session),body:{action:"logout"}}),"Revoke actual launcher session");
  await first.page.locator("#studio-editor-frame").waitFor({state:"detached",timeout:15000});
  console.log("PASS: "+studio+" actual launcher digest rejection, private editor mount, manual backup/retrieve and revoked session lock.");
 }finally{await c1.close();await c2.close();await bad.close();}
}

try{
const owner=await createUser(),other=await createUser(otherBranch);
for(const studio of ["megaframe","flyer"]){
 const recordKey=studio==="megaframe"?"project_qa_recovery":"p:current";
 const one=await openStudio(owner,studio),two=await openStudio(owner,studio),different=await openStudio(other,studio);
 assert.equal(one.draftKey,two.draftKey,"Same account recovery key stable across separate Auth sessions");
 assert.equal(one.draftScope,two.draftScope);
 assert.notEqual(one.draftKey,different.draftKey);
 assert.notEqual(one.draftScope,different.draftScope);
 const p1=await browserVault(one),p2=await browserVault(two),p3=await browserVault(different);
 const doc=makeDoc(studio,recordKey,1);
 const sealed=await writeVault(p1,studio,recordKey,doc);
 assert.deepEqual(await readVault(p1,studio,recordKey),doc);
 assert.equal(await readVault(p2,studio,recordKey),null,"Fresh device starts without local draft");
 assert.equal(await readVault(p3,studio,recordKey),null);
 assert.ok(sealed.encrypted&&!sealed.encrypted.includes("Synthetic"));
 assert.deepEqual(await cloud(one,{operation:"write",recordKey,...sealed,expectedVersion:0}),{status:"ok",version:1});
 assert.equal((await cloud(two,{operation:"write",recordKey,...sealed,expectedVersion:0})).status,"conflict");
 const read=await cloud(two,{operation:"read",recordKey});
 assert.equal(read.status,"ok");
 assert.deepEqual(await restoreVault(p2,studio,recordKey,read.record),doc);
 await assert.rejects(()=>restoreVault(p3,studio,recordKey,read.record),"Other account cannot decrypt copied ciphertext");
 assert.equal(await readVault(p3,studio,recordKey),null);
 assert.equal((await cloud(different,{operation:"read",recordKey})).status,"missing");
 assert.equal((await cloud(different,{operation:"list"})).items.length,0);
 const updated=makeDoc(studio,recordKey,2);
 const sealed2=await writeVault(p2,studio,recordKey,updated);
 assert.deepEqual(await cloud(two,{operation:"write",recordKey,...sealed2,expectedVersion:1}),{status:"ok",version:2});
 assert.equal((await cloud(one,{operation:"write",recordKey,...sealed,expectedVersion:1})).status,"conflict");
 const recovered=(await cloud(one,{operation:"read",recordKey})).record;
 assert.deepEqual(await restoreVault(p1,studio,recordKey,recovered),updated);
 const tampered={...recovered,encrypted:(recovered.encrypted[0]==="A"?"B":"A")+recovered.encrypted.slice(1)};
 await assert.rejects(()=>restoreVault(p1,studio,recordKey,tampered),"Corrupted cloud envelope is rejected");
 assert.deepEqual(await readVault(p1,studio,recordKey),updated,"Failed recovery preserves local draft");
 const direct=await request(api+"/rest/v1/ptg_studio_cloud_backups",{method:"GET",headers:{apikey:publicKey,authorization:"Bearer "+one.session.token}});
 assert.ok(direct.status===401||direct.status===403,"Authenticated browser cannot bypass gateway");
 ok(await request(authEdge,{headers:sessionHeaders(one.session),body:{action:"logout"}}),"Official PTG logout");
 assert.equal((await action(await signedBody(one,{operation:"read",recordKey}),{"x-ptg-studio-secret":gateway})).status,403,"Revoked session cannot recover a project");
 console.log("PASS: "+studio+" real Auth sign-in, ticket/proof, encrypted cross-session recovery, conflict, isolation, revocation.");
}
for(const studio of ["megaframe","flyer"])await fullEditorRecovery(studio);
for(const studio of ["megaframe","flyer"])await launcherRecovery(studio);
// Actual candidate PTG products controller, real login and branch-scoped
// MegaPost project SQL. Two independently signed-in sessions recover revisions.
const mp1=await signIn(owner),mp2=await signIn(owner),mpOther=await signIn(other);
async function project(session,operation,fields={},branchCode="QA"){
 return request(productEdge,{headers:sessionHeaders(session),body:{action:"megapost-project",operation,branchCode,...fields}});
}
const mpDoc={version:1,branch:"QA",barcode:"99999999",design:{headline:"Synthetic project",layers:[{x:12,y:34}]}};
const mpSave=ok(await project(mp1,"save",{title:"Synthetic MegaPost",document:mpDoc}),"Actual MegaPost save").result;
assert.equal(mpSave.revision,1);
const mpRead=ok(await project(mp2,"get",{id:mpSave.id}),"Cross-session MegaPost read").result;
assert.deepEqual(mpRead.document,mpDoc);
const mpDoc2={...mpDoc,design:{...mpDoc.design,headline:"Revision two"}};
assert.equal(ok(await project(mp2,"save",{id:mpSave.id,title:"Synthetic MegaPost",revision:1,document:mpDoc2}),"Revision update").result.revision,2);
assert.equal((await project(mp1,"save",{id:mpSave.id,title:"Stale version",revision:1,document:mpDoc})).status,400);
assert.deepEqual(ok(await project(mp1,"get",{id:mpSave.id}),"Verify current revision").result.document,mpDoc2);
assert.equal((await project(mpOther,"get",{id:mpSave.id})).status,403,"Cross-branch project retrieval forbidden");
assert.deepEqual(ok(await project(mpOther,"list",{},"QB"),"Other branch list").result,[]);
const reviewedCatalog={action:"master-import-reviewed",sourceFile:"fixture.xlsx",rows:[{barcode:"00000123",description:"Synthetic",brand:"Demo",category:"TV",sub_category:"LED"}]};
assert.equal((await request(productEdge,{headers:sessionHeaders(mp2),body:reviewedCatalog})).status,403,"Branch administrator cannot write reviewed global catalog");
assert.equal((await request(productEdge,{headers:{origin:issuer,apikey:publicKey},body:reviewedCatalog})).status,401,"Reviewed catalog requires authenticated app session");
const rawProject=await request(api+"/rest/v1/rpc/megapost_project_action",{headers:sessionHeaders(mp1),body:{p_actor:owner.id,p_branch:"QA",p_action:"get",p_id:mpSave.id}});
assert.ok([401,403,404].includes(rawProject.status),"Client cannot call service-only project RPC directly");
ok(await request(authEdge,{headers:sessionHeaders(mp1),body:{action:"logout"}}),"Official MegaPost logout");
assert.equal((await project(mp1,"get",{id:mpSave.id})).status,401);
assert.equal((await request(productEdge,{headers:sessionHeaders(mp1),body:reviewedCatalog})).status,401,"Revoked app session cannot import reviewed catalog");
console.log("PASS: official PTG login and MegaPost cloud revision, cross-session retrieval, branch isolation, RPC restriction and logout.");
console.log("PASS: isolated actual Auth/API/Edge protocol and candidate browser vault recovery; no production/staging data, no published packages.");
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
