const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch();
 try {
  const ctx=await browser.newContext({serviceWorkers:"block"});
  await ctx.route("**/*",r=>new URL(r.request().url()).origin==="http://127.0.0.1:4173"?r.continue():r.abort());
  const page=await ctx.newPage();page.on("dialog",d=>d.accept());
  const base="http://127.0.0.1:4173/first-megasaver-ptg";
  await page.goto(base+"/demo/");
  const prices=page.getByRole("region",{name:"Daily Price Change Center"});
  const scan=prices.getByRole("button",{name:"Review matching offers (up to 50)",exact:true});
  await scan.waitFor();await scan.click();
  await prices.getByText("All matching search rows loaded",{exact:true}).waitFor();
  assert.match(await prices.innerText(),/7 of 7 offer rows/);
  assert.match(await prices.innerText(),/2 page\(s\)/);
  assert.match(await prices.innerText(),/not all imported or future memo revisions/);
  await prices.getByRole("button",{name:"Tags for replacement",exact:false}).click();
  await prices.getByText(/Verified last-printed branch tag history/).waitFor();
  await prices.getByRole("button",{name:"Return to current page"}).click();
  await prices.getByText(/Current search page only/).waitFor();
  await scan.click();await prices.getByText("All matching search rows loaded",{exact:true}).waitFor();
  await page.getByRole("textbox",{name:"Search brand, model, barcode, description"}).fill("DEMO-AC10");
  await page.getByRole("button",{name:"SEARCH",exact:true}).click();
  await prices.getByText(/Current search page only/).waitFor();
  await scan.click();await prices.getByText("All matching search rows loaded",{exact:true}).waitFor();
  assert.match(await prices.innerText(),/1 of 1 offer rows/);
  async function saved(p,section){
    await section.getByRole("status").filter({hasText:"Saved locally"}).waitFor();
    await section.getByRole("button",{name:"Save project",exact:true}).waitFor();
  }
  for(const item of [
   {url:"/studios/local-demo/?studio=megaframe",field:"Title",first:"Frame revision one",second:"Frame revision two"},
   {url:"/studios/local-demo/?studio=flyer",field:"Title",first:"Flyer revision one",second:"Flyer revision two"},
   {url:"/studios/megapost/",field:"Sample description",first:"Post revision one",second:"Post revision two"}
  ]){
   console.log("Checking recovery:",item.url);
   await page.goto(base+item.url);
   const recovery=page.getByRole("region",{name:"Local project recovery"});
   const input=page.getByLabel(item.field,{exact:true});
   await recovery.getByText(/Local autosave ready|Saved locally/).waitFor();
   await input.fill(item.first);
   await recovery.getByRole("status").filter({hasText:"Saved locally"}).waitFor();
   // Wait for the saved payload, not merely a status label from an earlier save.
   const key=item.url.includes("megaframe")?"megaframe":item.url.includes("flyer")?"megaflyer":"megapost";
   const waitValue=async value=>page.waitForFunction(async ({key,value})=>new Promise(resolve=>{
     const r=indexedDB.open("branchline-r6-local-drafts-v1",1);
     r.onerror=()=>resolve(false);r.onsuccess=()=>{
      const db=r.result;const q=db.transaction("drafts","readonly").objectStore("drafts").get(key);
      q.onerror=()=>{db.close();resolve(false);};
      q.onsuccess=()=>{const v=q.result?.current?.value;db.close();resolve((v?.title??v?.description)===value);};
     };
    }),{key,value});
   const waitCommitted=async value=>{
    await waitValue(value);
    await page.waitForFunction(()=>{const el=document.querySelector('[aria-label="Local project recovery"]');return el?.dataset.r6Dirty==="false"&&el?.dataset.r6Pending==="false"&&Number(el?.dataset.r6Revision)>0;});
    assert.equal(await input.inputValue(),value);
   };
   await waitCommitted(item.first);
   await input.fill(item.second);await waitCommitted(item.second);
   console.log("Committed second revision",await recovery.getAttribute("data-r6-revision"),await input.inputValue());
   await page.reload();
   await waitValue(item.second);
   await recovery.getByText(/Saved project found/).waitFor();
   await recovery.getByRole("button",{name:"Restore saved draft",exact:true}).click();
   await recovery.getByRole("status").filter({hasText:"Latest saved project restored."}).waitFor();
   await page.waitForFunction(({field,value})=>Array.from(document.querySelectorAll("label")).some(label=>label.textContent.trim()===field&&label.querySelector("input")?.value===value),{field:item.field,value:item.second});
   assert.equal(await input.inputValue(),item.second);
   await recovery.getByRole("button",{name:"Restore previous version",exact:true}).click();
   await recovery.getByRole("status").filter({hasText:/Saved version restored|Saved locally/}).waitFor();
   await page.waitForFunction(({field,value})=>Array.from(document.querySelectorAll("label")).some(label=>label.textContent.trim()===field&&label.querySelector("input")?.value===value),{field:item.field,value:item.first});
   assert.equal(await input.inputValue(),item.first);
   await waitCommitted(item.first);
   if(item.url.includes("megapost")){
    const formatPanel=page.getByRole("region",{name:"Multi-format draft previews"});
    const canvas=page.getByLabel("Canvas",{exact:true}),originalLayout=await canvas.inputValue();
    await formatPanel.getByRole("button",{name:"Compare three formats"}).click();
    await formatPanel.getByRole("button",{name:"Compare three formats"}).waitFor();
    for(const name of ["Square","Story","Landscape"]){
      const fig=formatPanel.locator("figure").filter({hasText:name});await fig.waitFor();
      const img=fig.getByRole("img",{name:name+" watermarked draft preview"});
      assert.equal(await img.count(),1,name+" preview did not render");
      await img.evaluate(el=>{if(!el.complete||!el.naturalWidth)throw Error("Preview image unavailable");});
    }
    assert.equal(await canvas.inputValue(),originalLayout);
    assert.equal(await input.inputValue(),item.first);
    await input.fill("Updated format test");
    await formatPanel.locator("figure").first().waitFor({state:"detached"});
   }
  }
  console.log("PASS: three isolated creative draft stores restore the latest and previous committed revisions.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
