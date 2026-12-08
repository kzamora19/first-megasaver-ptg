const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const {setTimeout:delay}=require("node:timers/promises");
const host="http://127.0.0.1:4173",staging="https://example.supabase.co",url=host+"/first-megasaver-ptg/studios/megapost/";
(async()=>{
 const browser=await chromium.launch();
 try{
  const ctx=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:"block"});
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const offer={offer_id:"00000000-0000-0000-0000-000000000001",memo_id:"00000000-0000-0000-0000-000000000002",barcode:"00000528",description:"SYNTHETIC PRODUCT",brand:"DEMO",product_description:"Sample appliance",campaign:"TEST ONLY",category:"TV",memo_srp:32999,display_srp:32999,valid_from:date,valid_to:date,source_file:"Synthetic test.pdf",source_page:1,price_conflict:false,approval_id:null,advertised_price:null};
  const product={id:"product-1",memo_id:"memo-1",barcode:offer.barcode,description:offer.description,model:"DEMO-1",brand:offer.brand,category:offer.category,sub_category:"",remarks:"",srp:32999,tag_this:35000,price_memos:null};
  const locations=[
   {code:"CAU",name:"Cauayan",quantity:9,serialized:true},
   {code:"STG",name:"Santiago",quantity:7,serialized:true},
   {code:"TUG",name:"Tuguegarao",quantity:2,serialized:false},
   {code:"BAY",name:"Bayambang",quantity:5,serialized:false},
   {code:"ILA",name:"Ilagan",quantity:0,serialized:true},
   {code:"CABCT",name:"Cabanatuan",quantity:null,serialized:false},
  ];
  let username="qa-recovery",role="BRANCH_ADMIN",branch="STG",remoteDenied=false,sessionCalls=0;
  const calls=[],blocked=[];
  const cors={"access-control-allow-origin":host,"access-control-allow-headers":"*","access-control-allow-methods":"GET,POST,OPTIONS","content-type":"application/json"};
  const linked=code=>["CAU","STG","TUG","ILA","CABCT"].includes(code);
  await ctx.addInitScript(()=>localStorage.setItem("ptg_app_session_id","synthetic-recovery-session"));
  await ctx.route("**/*",async route=>{
   const u=new URL(route.request().url());
   if(u.origin===host)return route.continue();
   if(u.origin!==staging){blocked.push(u.hostname);return route.abort();}
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
   const body=route.request().postDataJSON()||{},action=body.action;
   calls.push({path:u.pathname,action});
   let payload={ok:true};
   if(u.pathname.endsWith("/ptg-auth")){
    sessionCalls++;
    payload.account={username,displayName:"Synthetic recovery tester",role,legacyRole:role==="BRANCH_ADMIN"?"BRANCH MANAGER":"SALES STAFF",branchCode:branch,branchName:locations.find(item=>item.code===branch)?.name||"Test Branch",mustChangePassword:false};
   }else if(u.pathname.endsWith("/ptg-logos"))payload.logos={};
   else if(action==="megapost-candidates"){if(remoteDenied)return route.fulfill({status:503,headers:cors,body:JSON.stringify({ok:false,message:"Synthetic unavailable"})});assert.equal(body.branchCode,branch);payload={ok:true,branchCode:branch,preview:true,offers:[offer]};}
   else if(action==="megapost-template"||action==="megapost-project"||action==="megapost-shared-photo"){assert.ok(!["save","delete"].includes(body.operation),"Unexpected cloud write");payload.result=[];}
   else if(action==="registry-branches")payload.branches=[{branch_code:branch,branch_name:"Test Branch"}];
   else if(action==="search"||action==="comparable-offers")payload={ok:true,products:[product],page:1,total:1};
   else if(action==="registry-candidates")payload.offers=[];
   else if(action==="inventory"&&body.include_serials){
    const location=locations.find(item=>item.code===body.branch_code);
    assert.equal(body.barcode,product.barcode);
    assert.ok(location&&(role==="SYSTEM_ADMIN"||(location.code===branch&&linked(branch))),"Serial lookup must stay within the authenticated branch");
    calls.at(-1).serialBranch=location.code;
    payload.serials=location.code==="STG"||role==="SYSTEM_ADMIN" ? [{serial:"SERIAL-"+location.code,branch:location.name,receivedOn:date}] : [];
   }else if(action==="inventory"){
    payload={ok:true,quantity:23,scope:"MACSBE quantity snapshots",branches:locations.map(item=>({
     ...item,locationCode:item.code,canViewSerials:role==="SYSTEM_ADMIN"||(item.code===branch&&linked(branch)),
     reportedAt:`${date}T12:29:52+08:00`,
    }))};
   }
   return route.fulfill({status:200,headers:cors,body:JSON.stringify(payload)});
  });
  const page=await ctx.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));page.on("dialog",d=>d.accept());
  if(process.argv.includes("--product-details")){
   for(const [testRole,testBranch,label,count,opensSerials] of [
    ["SYSTEM_ADMIN","STG",null],
    ["BRANCH_ADMIN","TUG","Tuguegarao",2,true],
    ["BRANCH_USER","STG","Santiago",7,true],
    ["BRANCH_USER","ILA","Ilagan",0,true],
    ["BRANCH_USER","BAY","Bayambang",5,false],
    ["BRANCH_USER","CABCT","Cabanatuan","Unavailable",false],
    ["BRANCH_USER","OTHER","Test Branch","Unavailable",false],
   ]){
    role=testRole;branch=testBranch;
    const start=calls.length;
    await page.goto(host+"/first-megasaver-ptg/products/");
    await page.getByRole("button",{name:"View product details for "+product.model}).click();
    const details=page.getByRole("dialog",{name:"Product details"});
    const quantity=details.getByRole("button",{name:"23 units. Show stock by branch"});
    await quantity.waitFor();
    await details.getByText("Currently searchable same-barcode offers checked.",{exact:false}).waitFor();
    assert.equal(await details.getByText("Visible price timeline",{exact:true}).count(),0);
    assert.equal(await details.getByText("Central promotion registry",{exact:true}).count(),0);
    assert.equal(await details.getByText("MACSBE quantity snapshots").count(),0);
    assert.equal(await details.getByRole("region",{name:"Price review warnings"}).isVisible(),true);
    const size=await quantity.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)/parseFloat(getComputedStyle(el.parentElement).fontSize));
    assert.ok(size>=1.25,"Quantity must be at least 25% larger than its label");
    const summary=details.locator(".legacy-product-stock");
    const ownLink=summary.getByRole("button",{name:/Show available serial numbers/});
    assert.deepEqual(await summary.locator("strong").allTextContents(),label?["Inventory quantity",label+" qty"]:["Inventory quantity"]);
    if(label){
     const own=summary.getByText(label+" qty",{exact:true}).locator("..");
     assert.equal(await own.innerText(),`${label} qty ${count}`);
     if(opensSerials){
      assert.equal(await ownLink.count(),1);
      const [totalBox,ownBox]=await Promise.all([quantity.boundingBox(),ownLink.boundingBox()]);
      assert.ok(ownBox.x>totalBox.x&&Math.abs(ownBox.y-totalBox.y)<2,"Branch quantity must sit beside the total");
      await ownLink.click();
      const serials=page.getByRole("dialog",{name:"Available serial numbers"});
      if(branch==="STG"){
       await serials.getByRole("cell",{name:"SERIAL-STG"}).waitFor();
       await serials.getByText("Reported quantity: 7. Available serials on file: 1.").waitFor();
      }else await serials.getByText("No available serial numbers on file for this location.").waitFor();
      assert.equal(await serials.locator(".legacy-product-stock").count(),0);
      assert.deepEqual(calls.slice(start).flatMap(call=>call.serialBranch?[call.serialBranch]:[]),[branch]);
      await serials.getByRole("button",{name:"← Product details",exact:true}).click();
      await quantity.waitFor();
     }else assert.equal(await ownLink.count(),0);
    }else assert.equal(await ownLink.count(),0);
    await quantity.click();
    const stock=page.getByRole("dialog",{name:"Stock by branch"});
    await stock.getByRole("cell",{name:"Santiago",exact:true}).waitFor();
    assert.deepEqual(await stock.getByRole("columnheader").allTextContents(),["Branch code","Branch name","Qty"]);
    assert.deepEqual(await stock.getByRole("cell").allTextContents(),locations.filter(item=>item.quantity>0).flatMap(item=>[item.code,item.name,String(item.quantity)]));
    const serialLink=stock.getByRole("button",{name:"Tuguegarao: 2 units. Show serial numbers"});
    if(role==="SYSTEM_ADMIN"){
     await serialLink.click();
     const serials=page.getByRole("dialog",{name:"Available serial numbers"});
     await serials.getByRole("cell",{name:"SERIAL-TUG"}).waitFor();
     await serials.getByRole("button",{name:"← Stock by branch"}).click();
     await stock.waitFor();
    }else{
     assert.equal(await serialLink.count(),0);
     assert.equal(await stock.getByRole("button",{name:"Cauayan: 9 units. Show serial numbers"}).count(),0);
    }
    assert.equal(calls.slice(start).filter(c=>c.action==="registry-candidates").length,0);
    assert.equal(await stock.getByText("MACSBE quantity snapshots").count(),0);
   }
   assert.deepEqual(errors,[]);
   console.log("PASS: PTG shows and opens only the signed-in branch quantity in Product Details while retaining all-location stock and existing serial access.");
   return;
  }
  const studio=page.getByRole("navigation",{name:"MegaPost tools"});
  const tool=name=>studio.getByRole("button",{name,exact:true}).click();
  const key=()=>username+"::"+branch;
  async function store(key,value,write=false){
   return page.evaluate(({key,value,write})=>new Promise((resolve,reject)=>{
    const r=indexedDB.open("megapost-projects-v1",1);
    r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("drafts"))r.result.createObjectStore("drafts");};
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{const db=r.result,tx=db.transaction("drafts",write?"readwrite":"readonly"),s=tx.objectStore("drafts"),q=write?s.put(value,key):s.get(key);let result;
     q.onsuccess=()=>{result=q.result;};tx.oncomplete=()=>{db.close();resolve(result);};tx.onabort=()=>{db.close();reject(tx.error);};tx.onerror=()=>{db.close();reject(tx.error);};
    };
   }),{key,value,write});
  }
  await page.goto(url);await studio.waitFor();
  await tool("Product Lookup");
  await page.getByLabel("Exact product barcode").fill(offer.barcode);
  await page.getByRole("button",{name:"Find active offers"}).click();
  await page.locator('input[name="offer"]').check();
  await page.getByLabel("Project name").fill("Protected recovery fixture");
  await tool("Projects");
  await page.getByRole("button",{name:"Save project",exact:true}).click();
  await page.getByText("Saved on this device.",{exact:true}).first().waitFor();
  let original=await store(key());
  assert.equal(original.localUi.title,"Protected recovery fixture");
  assert.equal(original.branch,"STG");
  await page.reload();await studio.waitFor();
  assert.equal(await page.getByLabel("Project name").inputValue(),"Protected recovery fixture");
  await tool("Export Artwork");
  assert.equal(await page.getByRole("button",{name:"Add to batch"}).isEnabled(),false);
  // Unauthorized account must not see the previous account's saved project.
  username="qa-other";await page.reload();await studio.waitFor();
  assert.equal(await page.getByLabel("Project name").inputValue(),"");
  assert.equal(await store(key()),undefined);
  username="qa-recovery";await page.reload();await studio.waitFor();
  await tool("Projects");
  // Corrupt the stored record only after all normal editor operations settle.
  await delay(900);original=await store(key());
  const malformed={...original,design:null};
  await store(key(),malformed,true);await page.reload();await studio.waitFor();
  await tool("Projects");
  await page.getByRole("alert").filter({hasText:"Original local draft preserved"}).waitFor();
  await page.getByRole("button",{name:"New Project",exact:true}).click();
  await page.getByText(/Local recovery is unresolved. Original draft preserved/).waitFor();
  assert.deepEqual(await store(key()),malformed);
  await tool("Product Lookup");
  await page.getByLabel("Exact product barcode").fill(offer.barcode);
  await page.getByRole("button",{name:"Find active offers"}).click();
  await page.locator('input[name="offer"]').check();
  await tool("Projects");
  assert.equal(await page.getByRole("button",{name:"Save project",exact:true}).isEnabled(),false);
  await delay(800);assert.deepEqual(await store(key()),malformed);
  // Restore the valid test fixture, then explicitly retrieve it through the editor.
  await store(key(),original,true);
  await page.getByRole("button",{name:"Retrieve saved project",exact:true}).click();
  await page.getByText("Previous local project recovered. Reconfirm the offer before export.",{exact:true}).first().waitFor();
  assert.equal(await page.getByLabel("Project name").inputValue(),"Protected recovery fixture");
  assert.ok(sessionCalls>=4);
  // Simulate changed role in the existing session. Recovery/save must reject.
  role="BRANCH_USER";await tool("Projects");await page.getByRole("button",{name:"Retrieve saved project",exact:true}).click();
  await page.getByText("Studio authorization changed. Reopen the workspace.",{exact:true}).waitFor();
  assert.equal(await page.getByLabel("Project name").inputValue(),"Protected recovery fixture");
  assert.deepEqual(errors,[]);
  assert.ok(calls.some(c=>c.action==="megapost-candidates"));
  console.log("PASS: protected MegaPost mock-session recovery, account separation, invalid-history overwrite prevention and changed-role rejection. No real backend requests.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
