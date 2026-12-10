// Real exported Data Desk UI; synthetic source, mock parser classification,
// authenticated-session fixture and mock receipt service. No network writes.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {readFile,stat} from "node:fs/promises";
import path from "node:path";
import * as XLSX from "xlsx";
const host="https://kzamora19.github.io",base="/first-megasaver-ptg/",dir=path.resolve("out");
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",args:["--no-sandbox"]});
try{
 const ctx=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:"block"});
 await ctx.addInitScript(()=>localStorage.setItem("ptg_app_session_id","synthetic-import-session"));
 const cors={"access-control-allow-origin":host,"access-control-allow-headers":"*","access-control-allow-methods":"GET,POST,OPTIONS","content-type":"application/json"};
 let commits=0,requests=0;const receipts=new Map();
 const parser=`export const TYPES={memo:"Memo / kiosk memo"};export function sourceLocations(){return []}
 export function inspectWorkbook(book,file,fileId,xlsx){return book.SheetNames.map((name,i)=>({id:fileId+":"+i,file,name,rows:xlsx.utils.sheet_to_json(book.Sheets[name],{header:1,defval:""}),config:{role:"memo",header:4,cols:{},reportDate:"",year:"",forecastYear:"",branch:"",cutoff:"",complete:false,blankZero:false,dateOrder:"mdy",validFrom:"",validTo:"",memoNumber:""}}));}`;
 await ctx.route("**/*",async route=>{
  const u=new URL(route.request().url());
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
  if(u.pathname==="/branchline/unified-import.mjs")return route.fulfill({contentType:"application/javascript",body:parser});
  const globals={"/branchline/sales-history.js":"BranchlineSalesHistory","/branchline/daily-history.js":"BranchlineDailyHistory","/branchline/inventory.js":"BranchlineInventory"};
  if(globals[u.pathname])return route.fulfill({contentType:"application/javascript",body:"window."+globals[u.pathname]+"={};"});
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
 assert.deepEqual(errors,[]);
 console.log("PASS real Data Desk UI: reload guard blocks modified requests and same reviewed memo recovers once (synthetic services only)");
 await ctx.close();
}finally{await browser.close();}
