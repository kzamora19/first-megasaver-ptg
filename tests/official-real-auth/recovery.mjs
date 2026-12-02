import assert from "node:assert/strict";
import {randomBytes,webcrypto} from "node:crypto";
import {createServer} from "node:http";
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
async function browserVault(device){
 const context=await browser.newContext({serviceWorkers:"block"});
 await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const page=await context.newPage();await page.goto(origin);
 await page.addScriptTag({path:fileURLToPath(new URL("./vault-"+device.studio+".js",import.meta.url))});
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
const rawProject=await request(api+"/rest/v1/rpc/megapost_project_action",{headers:sessionHeaders(mp1),body:{p_actor:owner.id,p_branch:"QA",p_action:"get",p_id:mpSave.id}});
assert.ok([401,403,404].includes(rawProject.status),"Client cannot call service-only project RPC directly");
ok(await request(authEdge,{headers:sessionHeaders(mp1),body:{action:"logout"}}),"Official MegaPost logout");
assert.equal((await project(mp1,"get",{id:mpSave.id})).status,401);
console.log("PASS: official PTG login and MegaPost cloud revision, cross-session retrieval, branch isolation, RPC restriction and logout.");
console.log("PASS: isolated actual Auth/API/Edge protocol and candidate browser vault recovery; no production/staging data, no published packages.");
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
