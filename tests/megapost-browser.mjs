import assert from "node:assert/strict";
import {chromium} from "playwright";
import {readFile,stat,mkdir} from "node:fs/promises";
import path from "node:path";
const host="https://kzamora19.github.io",base="/first-megasaver-ptg/",dir=path.resolve("out");
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",args:["--no-sandbox"]});
try{
 const ctx=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:"block",acceptDownloads:true});
 await ctx.addInitScript(()=>localStorage.setItem("ptg_app_session_id","synthetic-test-session"));
 const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 let approved=false;let saved=null;let historical=false;
 const offer={offer_id:"00000000-0000-0000-0000-000000000001",memo_id:"00000000-0000-0000-0000-000000000002",barcode:"00000528",description:"DEMO-55",brand:"DEMO",product_description:'55 inch UHD Smart TV',campaign:"PAYDAY SALE",category:"TV",memo_srp:32999,display_srp:32999,srp_source:"memo",valid_from:date,valid_to:date,source_file:"Synthetic test.pdf",source_page:1,price_conflict:false};
 const cors={"access-control-allow-origin":host,"access-control-allow-headers":"*","access-control-allow-methods":"POST,OPTIONS","content-type":"application/json"};
 await ctx.route("**/*",async route=>{
  const u=new URL(route.request().url());
  if(u.hostname==="example.supabase.co"){
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
   const body=route.request().postDataJSON()||{};let payload={ok:true};
   if(u.pathname.endsWith("/ptg-auth"))payload.account={username:"synthetic",displayName:"Synthetic tester",role:"BRANCH_ADMIN",legacyRole:"BRANCH MANAGER",branchCode:"STG",branchName:"TEST BRANCH",mustChangePassword:false};
   else if(body.action==="megapost-candidates"){payload.branchCode="STG";payload.preview=true;payload.offers=historical?[]:[{...offer,approval_id:approved?"synthetic-approval":null,advertised_price:approved?24495:null}];}
   else if(body.action==="master-search"){assert.equal(body.q,"DEMO-55");payload.products=[{barcode:offer.barcode,description:"DEMO-55",brand:"DEMO",category:"TV",sub_category:"Smart TV"}];}
   else if(body.action==="megapost-project"){
    if(body.operation==="save"){saved={id:"00000000-0000-0000-0000-000000000003",title:body.title,revision:1,can_edit:true,document:body.document};payload.result=saved;}
    else if(body.operation==="list")payload.result=saved?[saved]:[];
    else if(body.operation==="get")payload.result=saved;
   }else if(body.action==="megapost-shared-photo")payload.result=[];
   else if(body.action==="megapost-official-search"){payload.photos=[];payload.match="barcode";}
   return route.fulfill({status:200,headers:cors,body:JSON.stringify(payload)});
  }
  if(u.origin!==host||!u.pathname.startsWith(base))return route.abort();
  let f=path.resolve(dir,u.pathname.slice(base.length));if(!f.startsWith(dir+path.sep))return route.fulfill({status:404,body:""});
  try{if((await stat(f)).isDirectory())f=path.join(f,"index.html");const bytes=await readFile(f);const type=f.endsWith(".html")?"text/html":f.endsWith(".js")?"application/javascript":f.endsWith(".css")?"text/css":f.endsWith(".json")?"application/json":f.endsWith(".png")?"image/png":f.endsWith(".svg")?"image/svg+xml":"application/octet-stream";return route.fulfill({status:200,contentType:type,body:bytes});}catch{return route.fulfill({status:404,body:""});}
 });
 const page=await ctx.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto(host+base+"studios/megapost/");
 const studio=page.getByRole("navigation",{name:"MegaPost tools"});
 const tool=name=>studio.getByRole("button",{name,exact:true}).click();
 const apps=page.getByRole("navigation",{name:"Branchline applications",exact:true});
 assert.equal(await apps.getByRole("link",{name:"Open MegaPost Studio"}).getAttribute("aria-current"),"page");
 await apps.getByRole("button",{name:"Collapse application sidebar"}).click();
 assert.equal(await apps.getByRole("button",{name:"Expand application sidebar"}).getAttribute("aria-expanded"),"false");
 assert.equal(await studio.getByRole("button",{name:"Toggle sidebar"}).getAttribute("aria-expanded"),"true");
 await apps.getByRole("button",{name:"Expand application sidebar"}).click();
 await page.getByLabel("Exact product barcode").fill("00000528");
 await page.getByRole("button",{name:"Find active offers"}).click();
 await page.locator('input[name="offer"]').check();
 await tool("Export Artwork");
 await page.getByRole("button",{name:"Refresh draft preview"}).click();
 await page.getByAltText("Last generated artwork").waitFor();
 assert.equal(await page.getByRole("button",{name:"Add to batch"}).isEnabled(),false,"Unapproved offer cannot enter export queue");
 const data=await page.evaluate(()=>{const c=document.createElement("canvas");c.width=240;c.height=160;const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,240,160);x.fillStyle="#17364a";x.fillRect(30,30,180,100);x.fillStyle="#fff";x.fillRect(90,60,60,40);return c.toDataURL("image/png").split(",")[1];});
 await tool("Product Photos");
 await page.locator('input[type="file"][accept="image/png,image/jpeg,image/webp"]').setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer:Buffer.from(data,"base64")});
 const photo=page.getByAltText("Selected product cutout");await photo.waitFor();
 const alpha=await photo.evaluate(async i=>{await i.decode();const c=document.createElement("canvas");c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext("2d");x.drawImage(i,0,0);return [x.getImageData(0,0,1,1).data[3],x.getImageData(110,80,1,1).data[3]];});
 assert.deepEqual(alpha,[0,255],"Outer white becomes transparent, enclosed white product detail stays");
 const dropZone=page.getByLabel("Drop or paste a product photo");
 await dropZone.evaluate((target)=>{
  const transfer=new DataTransfer();
  transfer.items.add(new File(["invalid"],"invalid.txt",{type:"text/plain"}));
  target.dispatchEvent(new DragEvent("drop",{dataTransfer:transfer,bubbles:true,cancelable:true}));
 });
 await page.getByText("Choose PNG, JPEG or WebP up to 10 MB.",{exact:true}).waitFor();
 assert.ok(await photo.isVisible(),"Rejected replacement leaves the existing photo intact");
 for(const event of ["drop","paste"]){
  const previous=await photo.getAttribute("src");
  await dropZone.evaluate(async (target,{data,event})=>{
   const transfer=new DataTransfer();
   const source=new Image();source.src="data:image/png;base64,"+data;await source.decode();
   const canvas=document.createElement("canvas");canvas.width=source.width;canvas.height=source.height;
   const context=canvas.getContext("2d");context.drawImage(source,0,0);context.fillStyle=event==="drop"?"#ff0000":"#0000ff";context.fillRect(35,35,10,10);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
   transfer.items.add(new File([blob],"fixture.png",{type:"image/png"}));
   target.dispatchEvent(event==="drop"?new DragEvent("drop",{dataTransfer:transfer,bubbles:true,cancelable:true}):new ClipboardEvent("paste",{clipboardData:transfer,bubbles:true,cancelable:true}));
  },{data,event});
  await page.waitForFunction(prior=>document.querySelector("img[alt=\"Selected product cutout\"]")?.getAttribute("src")!==prior,previous);
 }
 await page.getByRole("button",{name:"Restore original"}).click();
 assert.ok((await photo.getAttribute("src")).startsWith("data:image/png"));
 await page.getByRole("button",{name:"Remove white background",exact:true}).click();
 await page.getByRole("button",{name:"Toggle sidebar"}).click();
 await tool("Text & WordArt");
 await page.getByLabel("Campaign headline").fill("PAYDAY\nSULIT BUYS");
 await page.getByLabel("Ready-made WordArt").selectOption("SUPER SAVINGS");
 await page.getByRole("button",{name:"Properties",exact:true}).click();
 await page.getByLabel("Left (%)",{exact:true}).fill("20");
 await page.getByLabel("Photo framing").selectOption("fill");
 await page.getByLabel("Lock aspect ratio").check();
 await page.getByLabel("Width (%)",{exact:true}).fill("32");
 assert.equal(await page.getByLabel("Height (%)",{exact:true}).inputValue(),"19");
 await page.getByLabel("Width (%)",{exact:true}).fill("64");
 await tool("Export Artwork");
 await page.getByRole("button",{name:"Refresh draft preview"}).click();
 await page.getByAltText("Last generated artwork").waitFor();
 await mkdir("megapost-test-artifacts",{recursive:true});
 await page.locator(".mp-board").screenshot({path:"megapost-test-artifacts/draft-editor.png"});
 approved=true;
 await tool("Product Lookup");
 await page.getByRole("button",{name:"Find active offers"}).click();
 await page.getByText("Choose an active source with current advertising authorization.",{exact:true}).waitFor();
 await page.locator('input[name="offer"]').check();
 await page.getByText("Authorized advertising amount:",{exact:false}).waitFor();
 await tool("Product Photos");
 await page.locator('input[type="file"][accept="image/png,image/jpeg,image/webp"]').setInputFiles({name:"synthetic-reselected.png",mimeType:"image/png",buffer:Buffer.from(data,"base64")});
 try{await page.getByAltText("Selected product cutout").waitFor();}catch(e){console.error("Photo upload diagnostic:",(await page.locator("[role=status]").allTextContents()).join(" | "),errors);throw e;}
 await tool("Export Artwork");
 await page.getByLabel("I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.").check();
 await page.getByRole("button",{name:"Add to batch"}).click();
 await page.getByRole("button",{name:"Export image",exact:true}).waitFor();
 const [download]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Export image",exact:true}).click()]);
 await download.saveAs("megapost-test-artifacts/approved-square.png");
 const png=await readFile("megapost-test-artifacts/approved-square.png");assert.equal(png.readUInt32BE(16),1080);assert.equal(png.readUInt32BE(20),1080);
 await page.getByLabel("Export resolution").selectOption("2");
 const downloadArtwork = async (button, file) => {
  const [result] = await Promise.all([page.waitForEvent("download"), page.getByRole("button",{name:button,exact:true}).click()]);
  await result.saveAs("megapost-test-artifacts/" + file);
  return readFile("megapost-test-artifacts/" + file);
 };
 const highResolution = await downloadArtwork("Export image", "approved-square-2x.png");
 assert.equal(highResolution.readUInt32BE(16),2160);
 assert.equal(highResolution.readUInt32BE(20),2160);
 await page.getByLabel("File format").selectOption("jpg");
 const jpeg = await downloadArtwork("Export image", "approved-square-2x.jpg");
 assert.equal(jpeg.readUInt16BE(0),0xffd8);
 await page.getByLabel("File format").selectOption("pdf");
 const pdf = (await downloadArtwork("Export PDF", "approved-square-2x.pdf")).toString("latin1");
 assert.ok(pdf.startsWith("%PDF-"));
 assert.ok(pdf.includes("/MediaBox [0 0 810. 810.]"));
 assert.ok(pdf.split(/\r?\n/).includes("/Width 2160"));
 assert.ok(pdf.split(/\r?\n/).includes("/Height 2160"));
 await page.getByLabel("Canvas size").selectOption("custom");
 await page.getByLabel("Width (px)").fill("960");
 await page.getByLabel("Height (px)").fill("1200");
 await page.getByRole("button",{name:"Apply size"}).click();
 await page.getByLabel("File format").selectOption("png");
 await page.getByLabel("Export resolution").selectOption("1");
 await page.getByLabel("File name (optional)").fill("custom-artwork");
 await page.getByLabel("I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.").check();
 const [customDownload]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Export current artwork"}).click()]);
 assert.equal(customDownload.suggestedFilename(),"custom-artwork.png");
 const custom=await readFile(await customDownload.path());
 assert.equal(custom.readUInt32BE(16),960);
 assert.equal(custom.readUInt32BE(20),1200);
 await tool("Background & Decorations");
 await page.getByLabel("Background type").selectOption("transparent");
 await tool("Export Artwork");
 await page.getByLabel("I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.").check();
 await page.getByLabel("File format").selectOption("jpg");
 assert.equal(await page.getByRole("button",{name:"Export current artwork"}).isEnabled(),false);
 await page.getByLabel("File format").selectOption("png");
 const alphaPng=await downloadArtwork("Export current artwork","custom-transparent.png");
 const cornerAlpha=await page.evaluate(async bytes=>{
  const image=new Image();image.src="data:image/png;base64,"+bytes;await image.decode();
  const canvas=document.createElement("canvas");canvas.width=image.width;canvas.height=image.height;
  const context=canvas.getContext("2d");context.drawImage(image,0,0);return context.getImageData(0,0,1,1).data[3];
 },alphaPng.toString("base64"));
 assert.equal(cornerAlpha,0,"Transparent background is preserved in the exported PNG");
 await tool("Background & Decorations");
 await page.getByLabel("Background type").selectOption("gradient");
 await page.getByLabel("Project name").fill("Synthetic project");
 await tool("Projects");
 await page.getByRole("button",{name:"Save to branch cloud"}).click();
 await page.getByText("Saved in your branch cloud workspace.",{exact:true}).waitFor();
 assert.equal(saved.document.branch,"STG");
 assert.deepEqual(saved.document.customSize,[960,1200]);
 assert.equal(saved.document.design.layerOptions.photo.imageFit,"fill");
 assert.ok(!("offer" in saved.document),"Project saves source identity, not cached private price");
 await page.getByRole("button",{name:"Retrieve cloud project"}).click();
 await page.getByText("Project restored. Review the current offer and reconfirm before export.",{exact:true}).waitFor();
 assert.equal(await page.getByLabel("Canvas size").inputValue(),"custom");
 await tool("Export Artwork");
 assert.equal(await page.getByRole("button",{name:"Add to batch"}).isEnabled(),false);
 await tool("Product Lookup");
 await page.getByRole("button",{name:"Toggle sidebar"}).click();
 await page.getByRole("button",{name:"Layers",exact:true}).click();
 const inspector=page.getByRole("complementary",{name:"Layer inspector"});
 await inspector.getByRole("button",{name:"Campaign title",exact:true}).click();
 assert.equal(await page.locator(".mp-layer.selected").innerText(),"Campaign title");
 await inspector.getByRole("button",{name:"Hide Campaign title"}).click();
 assert.equal(await page.locator(".mp-layer").filter({hasText:"Campaign title"}).count(),0);
 await inspector.getByRole("button",{name:"Show Campaign title"}).click();
 await inspector.getByRole("button",{name:"Bring to front",exact:true}).click();
 assert.match(await inspector.locator(".mp-layer-row").first().innerText(),/Campaign title/);
 await inspector.getByRole("button",{name:"Send to back",exact:true}).click();
 assert.match(await inspector.locator(".mp-layer-row").last().innerText(),/Campaign title/);
 await inspector.getByRole("button",{name:"Drag Campaign title to reorder"}).dragTo(inspector.locator(".mp-layer-row").first());
 assert.match(await inspector.locator(".mp-layer-row").first().innerText(),/Campaign title/);
 const headlineLayer=page.locator(".mp-layer").filter({hasText:"Campaign title"});
 await headlineLayer.press("ArrowRight");
 await inspector.getByRole("button",{name:"Properties",exact:true}).click();
 assert.equal(await page.getByLabel("Left (%)",{exact:true}).inputValue(),"16");
 await headlineLayer.press("Control+z");
 assert.equal(await page.getByLabel("Left (%)",{exact:true}).inputValue(),"15");
 await headlineLayer.press("Control+Shift+z");
 assert.equal(await page.getByLabel("Left (%)",{exact:true}).inputValue(),"16");
 await page.getByLabel("Align to canvas").selectOption("left");
 assert.equal(await page.getByLabel("Left (%)",{exact:true}).inputValue(),"0");
 await page.getByLabel("Align to canvas").selectOption("center");
 assert.equal(await page.getByLabel("Left (%)",{exact:true}).inputValue(),"15");
 await inspector.getByRole("button",{name:"Layers",exact:true}).click();
 await inspector.getByRole("button",{name:"Lock Campaign title"}).click();
 await inspector.getByRole("button",{name:"Properties",exact:true}).click();
 assert.equal(await page.getByLabel("Rotation (°)").isEnabled(),false);
 await tool("Export Artwork");
 await page.getByLabel("I checked the product photo, branch, availability, public restrictions and freebie wording against the authorized memo.").check();
 await page.getByRole("button",{name:"Generate preview",exact:true}).click();
 await page.getByAltText("Approved promotion artwork preview").waitFor();
 await tool("Product Lookup");
 await inspector.getByRole("button",{name:"Layers",exact:true}).click();
 await page.getByRole("button",{name:"Collapse editing panel"}).click();
 await page.getByRole("button",{name:"Editing panel",exact:true}).click();
 for(const [name,width,height] of [["desktop",1440,1000],["laptop",1100,780],["tablet",768,900],["mobile",390,844]]){
  await page.setViewportSize({width,height});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+" layout must stay within viewport");
  await page.getByRole("button",{name:"Focus mode"}).click();
  assert.equal(await inspector.count(),0);
  assert.ok(await page.locator(".mp-board").isVisible());
  await page.getByRole("button",{name:"Focus mode"}).click();
  if(width<850){
   await page.getByRole("button",{name:"Collapse editing panel"}).click();
   await page.getByRole("button",{name:"Hide inspector"}).click();
  }
  assert.equal(await apps.count(),width<850?0:1);
  if(width<850){
   await page.getByRole("button",{name:"Open application list"}).click();
   assert.ok(await apps.getByRole("link",{name:"Open Data Desk"}).isVisible());
   await apps.getByRole("link",{name:"Open Data Desk"}).press("Escape");
   assert.equal(await apps.count(),0);
  }
  await page.screenshot({path:"megapost-test-artifacts/workspace-"+name+".png",fullPage:true});
  if(width<850){
   await tool("Product Lookup");
   await page.getByRole("button",{name:"Show inspector"}).click();
  }
 }
 await page.setViewportSize({width:1440,height:1000});
 await tool("Projects");
 historical=true;
 await page.getByRole("button",{name:"Retrieve cloud project"}).click();
 await page.getByText("Historical project restored as a draft. Choose a current offer for this barcode before exporting.",{exact:true}).waitFor();
 await tool("Export Artwork");
 assert.equal(await page.getByRole("button",{name:"Add to batch"}).isEnabled(),false);
 await tool("Product Photos");
 await page.getByAltText("Selected product cutout").waitFor();
 await tool("Product Lookup");
 await page.getByRole("button",{name:"Brand or model",exact:true}).click();
 await page.getByLabel("Brand, model or description").fill("DEMO-55");
 await page.getByRole("button",{name:"Search product catalog"}).click();
 historical=false;
 await page.getByRole("button",{name:"DEMO · DEMO-55 · 00000528"}).click();
 await page.locator("input[name=offer]").check();
 await page.getByText("Authorized advertising amount:",{exact:false}).waitFor();
 await tool("Product Photos");
 await page.getByAltText("Selected product cutout").waitFor();
 await page.getByLabel("Canvas size").selectOption("instagramStory");
 assert.equal(await page.getByLabel("Canvas size").inputValue(),"instagramStory");
 await page.getByRole("button",{name:"Weekend Sale",exact:true}).click();
 assert.equal(await page.getByRole("button",{name:"Weekend Sale",exact:true}).getAttribute("aria-pressed"),"true");
 assert.deepEqual(errors,[]);
 console.log("PASS actual MegaPost browser editor: source lookup, approval blocking, transparent cutout, WordArt, layer edits, verified PNG/JPEG/PDF export, cloud project UI and four viewport layouts");
 await ctx.close();
}finally{await browser.close();}
