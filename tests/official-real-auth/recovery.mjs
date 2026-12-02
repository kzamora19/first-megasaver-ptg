import assert from "node:assert/strict";
import {randomBytes,webcrypto} from "node:crypto";
import {createServer} from "node:http";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
const {subtle}=webcrypto;
const api=process.env.SUPABASE_URL,adminKey=process.env.SUPABASE_SERVICE_ROLE_KEY,publicKey=process.env.SUPABASE_ANON_KEY;
const edge="http://127.0.0.1:8000",issuer="https://qa-branchline.invalid",gateway=process.env.PTG_STUDIO_GATEWAY_SECRET;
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
const branch=await insert("branches",{branch_code:"QA"});
async function createUser(){
 const email="qa-"+randomBytes(12).toString("hex")+"@example.invalid",password=randomBytes(32).toString("base64url")+"!1A";
 const u=ok(await request(api+"/auth/v1/admin/users",{headers:serviceHeaders,body:{email,password,email_confirm:true}}),"Create synthetic Auth user");
 await insert("user_profiles",{id:u.id,role_key:"BRANCH_ADMIN",legacy_role:"BRANCH MANAGER",display_name:"Synthetic recovery tester"});
 return {id:u.id,email,password};
}
async function signIn(user){
 const token=ok(await request(api+"/auth/v1/token?grant_type=password",{headers:{apikey:publicKey},body:{email:user.email,password:user.password}}),"Actual Auth sign-in");
 assert.equal(token.user.id,user.id);
 const session=await insert("app_sessions",{user_id:user.id,branch_id:branch.id,session_version:1,expires_at:new Date(Date.now()+3600000).toISOString()});
 return {id:session.id,token:token.access_token};
}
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
const owner=await createUser(),other=await createUser();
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
 ok(await request(api+"/rest/v1/app_sessions?id=eq."+one.session.id,{method:"PATCH",headers:serviceHeaders,body:{revoked_at:new Date().toISOString()}}),"Revoke fixture session");
 assert.equal((await action(await signedBody(one,{operation:"read",recordKey}),{"x-ptg-studio-secret":gateway})).status,403,"Revoked session cannot recover a project");
 console.log("PASS: "+studio+" real Auth sign-in, ticket/proof, encrypted cross-session recovery, conflict, isolation, revocation.");
}
console.log("PASS: isolated actual Auth/API/Edge protocol and candidate browser vault recovery; no production/staging data, no published packages.");
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
