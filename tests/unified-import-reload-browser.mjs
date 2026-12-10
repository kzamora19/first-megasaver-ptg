// Real exported Data Desk UI and pinned Workspace parser; synthetic source,
// authenticated-session fixture and mock receipt service. No network writes.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {readFile,stat} from "node:fs/promises";
import path from "node:path";
import {execFileSync} from "node:child_process";
import * as XLSX from "xlsx";
const host="https://kzamora19.github.io",base="/first-megasaver-ptg/",dir=path.resolve("out");
const workspace=path.resolve(process.env.QA_WORKSPACE_PARSER_ROOT||"qa-workspace");
assert.equal(execFileSync("git",["-C",workspace,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),"3f6048bb2ba1a1919bd02d28414c99fcd35a6df6","Use exact tested Workspace parser candidate");
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",args:["--no-sandbox"]});
try{
 const ctx=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:"block"});
 await ctx.addInitScript(()=>{
  localStorage.setItem("ptg_app_session_id","synthetic-import-session");
  const user={id:"00000000-0000-4000-8000-000000000001",aud:"authenticated",role:"authenticated",app_metadata:{},user_metadata:{},created_at:"2020-01-01T00:00:00Z"};
  const expires_at=Math.floor(Date.now()/1000)+3600;
  const encode=value=>btoa(JSON.stringify(value)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  const token=encode({alg:"HS256",typ:"JWT"})+"."+encode({sub:user.id,role:"authenticated",exp:expires_at})+".c3ludGhldGlj";
  localStorage.setItem("sb-sales-example-auth-token",JSON.stringify({access_token:token,refresh_token:"synthetic",token_type:"bearer",expires_at,expires_in:3600,user}));
 });
 const cors={"access-control-allow-origin":host,"access-control-allow-headers":"*","access-control-allow-methods":"GET,POST,OPTIONS","content-type":"application/json"};
 let commits=0,requests=0;const receipts=new Map();
 let classificationCommits=0,classificationPreviews=0,classificationAllowed=true;
 const classificationResult={products:1,rows:1,brand_fields:0,category_fields:1,subcategory_fields:1};
 let classificationDigest="";
 await ctx.route("**/*",async route=>{
  const u=new URL(route.request().url());
  if(u.hostname==="sales-example.supabase.co"){
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
   let data;
   const body=route.request().method()==="POST"?route.request().postDataJSON()??{}:{};
   const operation=u.pathname.split("/").at(-1);
   if(u.pathname==="/auth/v1/user")data={id:"00000000-0000-4000-8000-000000000001",aud:"authenticated",role:"authenticated",app_metadata:{},user_metadata:{}};
   else if(operation==="profiles")data={role:classificationAllowed?"admin":"manager",active:true,dealer_id:"qa-dealer"};
   else if(operation==="branches")data=[{id:"00000000-0000-4000-8000-000000000011",name:"QA branch",code:"STG"}];
   else if(operation==="unified_import_capabilities")data={version:1};
   else if(operation==="branchline_unified_inventory_v2_capability")data={version:2,catalog_insert_only:true,reference_receipts:true,preserves_dependent_history:true,classification_fill_only:true,classification_category_only:true};
   else if(operation==="branchline_classification_review"){
    assert.equal(body.p_apply,false);assert.equal(body.p_items.length,1);
    assert.equal(body.p_items[0].barcode,"00000002");assert.equal(body.p_items[0].brand,"");
    assert.equal(body.p_items[0].category,"TV");assert.equal(body.p_items[0].sub_category,"LED");assert.ok(!("srp" in body.p_items[0]));
    classificationPreviews++;data=classificationResult;
   }else if(operation==="branchline_begin_import_plan"){
    assert.equal(body.p_steps,1);assert.equal(body.p_new,false);assert.match(body.p_digest,/^[a-f0-9]{64}$/);
    classificationDigest=body.p_digest;data={id:"00000000-0000-4000-8000-000000000111",committed:0,complete:false};
   }else if(operation==="branchline_import_plan_step"){
    assert.ok(classificationDigest);assert.equal(body.p_operation,"branchline_fill_missing_classifications");assert.equal(body.p_index,0);
    assert.equal(body.p_payload.p_items[0].brand,"");assert.equal(body.p_payload.p_items[0].category,"TV");assert.ok(!("srp" in body.p_payload.p_items[0]));
    classificationCommits++;data=classificationResult;
   }else throw Error("Unexpected synthetic Sales Tracker request "+u.pathname);
   return route.fulfill({status:200,headers:cors,body:JSON.stringify(data)});
  }
  if(u.hostname==="example.supabase.co"){
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
   const body=route.request().postDataJSON()??{};let payload={ok:true};
   if(u.pathname.endsWith("/ptg-auth"))payload.account={username:"qa-import",displayName:"Synthetic import tester",role:"SYSTEM_ADMIN",legacyRole:"SYSTEM ADMIN",branchCode:null,branchName:null,mustChangePassword:false};
   else if(u.pathname.endsWith("/ptg-logos"))payload.logos={};
   else if(body.action==="memo-capability")payload.capability={version:1,skip_only:true,typed_identity:true};
   else if(body.action==="import-reviewed"){
    requests++;assert.equal(body.memoId,"QA01-00000001-261201-261231");assert.equal(body.memoType,"MEMO_LIST");assert.equal(body.products.length,1);
    const key=JSON.stringify(body);
    if(!receipts.has(key)){commits++;receipts.set(key,{receiptId:"synthetic-memo-receipt",recovered:false});return route.fulfill({status:503,headers:cors,body:JSON.stringify({ok:false,message:"Synthetic lost response after commit"})});}
    payload={ok:true,receipt:{...receipts.get(key),recovered:true},summary:{skipped:false,duplicate:false,totalProducts:1}};
   }else if(["import","master-import","master-import-reviewed"].includes(body.action))throw Error("Unexpected mutation "+body.action);
   return route.fulfill({status:200,headers:cors,body:JSON.stringify(payload)});
  }
  if(u.origin!==host)return route.abort();
  if(u.pathname.startsWith("/branchline/")){
   const relative=decodeURIComponent(u.pathname.slice("/branchline/".length));
   // Only actual reviewed shared parser code may be requested.
   if(!/^(?:unified-import\.mjs|branch-inventory-import\.mjs|sales-history\.js|daily-history\.js|inventory\.js|import-engine\/[a-zA-Z0-9._/-]+\.mjs)$/.test(relative)||relative.includes(".."))return route.fulfill({status:404,body:""});
   const file=path.resolve(workspace,relative);
   if(!file.startsWith(workspace+path.sep))return route.fulfill({status:404,body:""});
   return route.fulfill({contentType:"application/javascript",body:await readFile(file)});
  }
  if(!u.pathname.startsWith(base))return route.fulfill({status:404,body:""});
  let file=path.resolve(dir,decodeURIComponent(u.pathname.slice(base.length)));
  if(file!==dir&&!file.startsWith(dir+path.sep))return route.fulfill({status:404,body:""});
  try{if((await stat(file)).isDirectory())file=path.join(file,"index.html");
   const type=file.endsWith(".html")?"text/html":file.endsWith(".js")?"application/javascript":file.endsWith(".css")?"text/css":file.endsWith(".json")?"application/json":file.endsWith(".png")?"image/png":"application/octet-stream";
   return route.fulfill({contentType:type,body:await readFile(file)});
  }catch{return route.fulfill({status:404,body:""});}
 });
 function workbook(price){
  const rows=[["SPECIAL PROMOTIONS MEMO"],["Period Covered: December 01, 2026 - December 31, 2026"],["MEMO NUMBER : QA01-00000001-261201-261231"],["","","","","","","","6 Months 0%","9 Months 0%","12 Months 0%","18 Months 0%","24 Months 0%","REMARKS"],["BRAND","CATEGORY","BARCODE","MODEL","SRP","CASH PAYMENT ONLY","TAG THIS","","","","","",""],["QA BRAND","TV","00000001","QA MODEL",100,80,price,90,95,100,110,120,""]];
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),"MemoList");
  return {name:"qa-memo.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:Buffer.from(XLSX.write(book,{type:"buffer",bookType:"xlsx"}))};
 }
 const page=await ctx.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
 async function prepare(price){
  await page.locator('input[type="file"]').first().setInputFiles(workbook(price));
  await page.getByRole("checkbox",{name:/I verified the PDF types and destinations/}).check();
  await page.getByRole("button",{name:"Open destination reviews"}).click();
  await page.getByRole("button",{name:/Inspect 1 routed workbook/}).click();
  await page.getByRole("checkbox",{name:"Branchline price memos",exact:true}).check();
  await page.getByRole("button",{name:"Extract and review"}).click();
  await page.getByText("Review ready. Nothing has been saved.",{exact:true}).waitFor();
  await page.getByRole("checkbox",{name:"I reviewed the counts and destinations."}).check();
  await page.getByRole("button",{name:"Import reviewed data"}).click();
 }
 const markerCount=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith("branchline-unified-import-v1:")).length);
 await page.goto(host+base+"data-desk/");
 await prepare(90);
 await page.getByText(/A receipt response was not confirmed/).waitFor();
 assert.equal(commits,1);assert.equal(requests,1);assert.equal(await markerCount(),1);
 await page.reload();
 await prepare(99);
 await page.getByText(/An earlier workbook import has not finished or been reconciled/).waitFor();
 assert.equal(requests,1);assert.equal(commits,1);assert.equal(await markerCount(),1);
 await page.reload();
 await prepare(90);
 await page.getByText(/Import complete\. Saved: 1\. Skipped: 0/).waitFor();
 assert.equal(requests,2);assert.equal(commits,1);assert.equal(await markerCount(),0);
 // Exercise forecast-only classification through the actual exported browser UI.
 const forecast=XLSX.utils.book_new();XLSX.utils.book_append_sheet(forecast,XLSX.utils.aoa_to_sheet([
  ["Item Category","Sub Category","item Code","Item Name","SRP"],["TV","LED","00000002","QA FORECAST MODEL",100]
 ]),"SalesForecast_w_srp");
 await page.goto(host+base+"data-desk/");
 await page.locator('input[type="file"]').first().setInputFiles({name:"QA Forecast 2020.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:Buffer.from(XLSX.write(forecast,{type:"buffer",bookType:"xlsx"}))});
 await page.getByRole("checkbox",{name:/I verified the PDF types and destinations/}).check();
 await page.getByRole("button",{name:"Open destination reviews"}).click();
 await page.getByRole("button",{name:/Inspect 1 routed workbook/}).click();
 const fill=page.getByRole("checkbox",{name:/Sales Tracker · Fill missing classifications only/});
 classificationAllowed=false;await fill.check();
 await page.getByText("An active Sales Tracker administrator account is required.",{exact:true}).waitFor();
 assert.equal(classificationCommits,0);
 classificationAllowed=true;await fill.check();
 await page.getByRole("button",{name:"Extract and review"}).click();
 await page.getByText("Review ready. Nothing has been saved.",{exact:true}).waitFor();
 await page.getByText("Classification evidence · 1 barcodes",{exact:true}).waitFor();
 await page.getByRole("cell",{name:"Not supplied",exact:true}).waitFor();
 assert.equal(classificationPreviews,1);assert.equal(classificationCommits,0);
 await page.getByRole("checkbox",{name:"I reviewed the counts and destinations."}).check();
 await page.getByRole("button",{name:"Import reviewed data"}).click();
 await page.getByText(/Import complete\. Saved: 1\. Skipped: 0/).waitFor();
 assert.equal(classificationCommits,1);assert.equal(await markerCount(),0);
 console.log("PASS actual forecast classification browser flow: non-admin denied, evidence preview, explicit confirmation and fill-only receipt");
 assert.deepEqual(errors,[]);
 console.log("PASS real Data Desk UI + pinned Workspace parser: reload guard blocks modified requests and same reviewed memo recovers once (synthetic services only)");
 await ctx.close();
}finally{await browser.close();}
