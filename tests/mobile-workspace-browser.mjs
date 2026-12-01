import assert from "node:assert/strict";
import {readFile,stat} from "node:fs/promises";
import path from "node:path";
import {chromium} from "playwright";
const host="https://kzamora19.github.io", base="/first-megasaver-ptg/";
const dir=path.resolve("out");
const browser=await chromium.launch({headless:true});
try{
 for(const viewport of [{width:390,height:844},{width:844,height:390},{width:1440,height:920}]){
  const ctx=await browser.newContext({viewport,serviceWorkers:"block"});
  await ctx.route("**/*",async route=>{
   const u=new URL(route.request().url());
   if(u.origin!==host)return route.abort();
   if(u.pathname===base+"data-desk/"||u.pathname===base+"login/"||u.pathname===base+"studios/"||u.pathname===base+"studios/megapost/"||u.pathname==="/branchline/"){
    return route.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><input aria-label="Draft"><button class="ptg-menu-toggle">Internal menu</button><header class="mp-header"><a href="/first-megasaver-ptg/studios/megapost/">MegaPost app</a><a href="/first-megasaver-ptg/">PTG app</a></header>'});
   }
   if(!u.pathname.startsWith(base))return route.fulfill({status:404,body:""});
   let name=path.resolve(dir,u.pathname.slice(base.length));
   if(!name.startsWith(dir+path.sep))return route.fulfill({status:404,body:""});
   try{if((await stat(name)).isDirectory())name=path.join(name,"index.html");const body=await readFile(name);
    const type=name.endsWith(".html")?"text/html":name.endsWith(".js")?"application/javascript":name.endsWith(".css")?"text/css":name.endsWith(".json")?"application/json":name.endsWith(".png")?"image/png":"application/octet-stream";
    return route.fulfill({contentType:type,body});
   }catch{return route.fulfill({status:404,body:""});}
  });
  const page=await ctx.newPage();
  await page.goto(host+base+"workspace/mobile/");
  const brand=page.locator(".mobile-workspace-brand");
  await brand.waitFor();
  assert.ok(await page.locator(".mobile-workspace-home .mobile-workspace-choice").count()===6);
  await page.locator(".mobile-workspace-header").evaluate(el=>el.setAttribute("data-persistent-probe","original"));
  const originalHeader=await page.locator(".mobile-workspace-header").boundingBox();
  // Open PTG; the original shell remains mounted.
  await page.locator(".mobile-workspace-home").getByRole("button",{name:/Price Tag Generator/}).click();
  await page.frameLocator('iframe[title="Price Tag Generator"]').getByRole("textbox",{name:"Draft"}).fill("unsaved");
  assert.equal(await page.locator("header nav").count(),0);
  assert.equal(await page.locator(".mobile-workspace-brand").count(),1);
  assert.equal(await page.frameLocator('iframe[title="Price Tag Generator"]').locator("html.bl-mobile-embedded").count(),1);
  for(const name of ["Sales Tracker","MegaFrame Studio","MegaFlyer Studio","MegaPost Studio","Data Desk","Price Tag Generator"]){
   await brand.click();
   await page.locator("#mobile-app-list").getByRole("button",{name:new RegExp(name)}).click();
   await page.locator('iframe[title="'+name+'"]').waitFor({state:"visible"});
   assert.equal(await page.locator(".mobile-workspace-header").getAttribute("data-persistent-probe"),"original");
   assert.equal((await page.locator(".mobile-workspace-header").boundingBox()).height,originalHeader.height);
   if(name!=="Price Tag Generator")await page.frameLocator('iframe[title="'+name+'"]').getByRole("textbox",{name:"Draft"}).fill(name+" draft");
   assert.equal(await page.locator("#mobile-app-list").count(),0);
   assert.equal(await page.locator("header nav").count(),0);
  }
  assert.equal(await page.frameLocator('iframe[title="Price Tag Generator"]').getByRole("textbox",{name:"Draft"}).inputValue(),"unsaved");
  // Switching via a child app header must preserve both original documents.
  const ptg=page.frameLocator('iframe[title="Price Tag Generator"]');
  const post=page.frameLocator('iframe[title="MegaPost Studio"]');
  await ptg.getByRole("link",{name:"MegaPost app"}).click();
  await page.locator('iframe[title="MegaPost Studio"]').waitFor({state:"visible"});
  await post.getByRole("textbox",{name:"Draft"}).fill("unfinished MegaPost design");
  await post.getByRole("link",{name:"PTG app"}).click();
  await page.locator('iframe[title="Price Tag Generator"]').waitFor({state:"visible"});
  assert.equal(await ptg.getByRole("textbox",{name:"Draft"}).inputValue(),"unsaved");
  await ptg.getByRole("link",{name:"MegaPost app"}).click();
  assert.equal(await post.getByRole("textbox",{name:"Draft"}).inputValue(),"unfinished MegaPost design");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  for(const name of ["Sales Tracker","MegaFrame Studio","MegaFlyer Studio","Data Desk"]){
   if(viewport.width>=1000)await page.getByRole("button",{name:"Switch to "+name,exact:true}).click();
   else{await brand.click();await page.locator("#mobile-app-list").getByRole("button",{name:new RegExp(name)}).click();}
   assert.equal(await page.frameLocator('iframe[title="'+name+'"]').getByRole("textbox",{name:"Draft"}).inputValue(),name+" draft");
  }
  const header=await page.locator(".mobile-workspace-header").boundingBox();
  assert.ok(header.height<=(viewport.width>=1000?100:64),"Compact primary header");
  assert.equal(await page.locator(".mobile-workspace").evaluate(e=>getComputedStyle(e).position),"fixed");
  assert.equal(await page.locator(".mobile-workspace-header").evaluate(e=>Math.round(e.getBoundingClientRect().top)),0);
  // A previously authenticated session must not expose its cached frames
  // after logout or identity replacement.
  await page.evaluate(()=>localStorage.setItem("ptg_app_session_id","test-session"));
  await page.waitForTimeout(1200);
  await page.evaluate(()=>localStorage.removeItem("ptg_app_session_id"));
  await page.locator(".mobile-workspace-home").waitFor({state:"visible"});
  assert.equal(await page.locator(".mobile-workspace-content iframe").count(),1);
  await page.locator(".mobile-workspace-home").getByRole("button",{name:/Sales Tracker/}).click();
  assert.equal(await page.frameLocator('iframe[title="Sales Tracker"]').getByRole("textbox",{name:"Draft"}).inputValue(),"Sales Tracker draft");
  console.log("PASS actual exported mobile workspace",viewport.width,"six app choices, fixed header, retained drafts");
  await ctx.close();
 }
 // Exercise the actual PTG CSS against the sidebar/header DOM contract. These
 // fixtures are not a live authenticated device or a private Studio session.
 const globalCss=await readFile("app/globals.css","utf8");
 const officialCss=await readFile("app/official-navigation.css","utf8");
 for(const width of [390,1440]){
  const page=await browser.newPage({viewport:{width,height:820}});
  await page.route("**/*",route=>route.abort());
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+globalCss+'\n'+officialCss+'</style><div class="ptg-unified-host ptg-web-r6"><nav class="ptg-universal-app-rail"><button class="ptg-official-brand-logo">Brand</button><span class="ptg-r6-wordmark">Branchline.</span><div class="ptg-r6-megasaver">1st Megasaver</div><a class="ptg-official-app-choice">PTG</a><a class="ptg-official-app-choice">Sales</a><a class="ptg-official-app-choice">Frame</a><a class="ptg-official-app-choice">Flyer</a><a class="ptg-official-app-choice">Post</a><details class="ptg-r6-account"><summary>Account</summary></details></nav><div class="ptg-app"><aside class="ptg-sidebar" data-menu-open="true"><div class="ptg-sidebar-header"><a class="ptg-brand"><span class="ptg-brand-lockup"><img class="ptg-brand-wide-logo" alt=""><small>PRICE TAG GENERATOR</small></span></a><button class="ptg-menu-toggle">☰</button></div><div class="ptg-sidebar-content"><div class="ptg-sidebar-menu"><nav><a class="ptg-nav-item active"><span class="ptg-nav-icon">⌕</span><span class="ptg-nav-text">Product Search &amp; Queue</span></a></nav></div></div></aside><div class="ptg-workspace-content">Workspace</div></div></div>');
  const text=page.locator(".ptg-nav-text");const bounds=await text.boundingBox();
  assert.ok(bounds.width>100,"Menu text uses available width rather than icon dimensions");
  if(width===1440){
   const rail=page.locator(".ptg-universal-app-rail");
   assert.equal(await rail.evaluate(e=>getComputedStyle(e).flexDirection),"row");
   assert.ok((await rail.boundingBox()).width>=1400,"Desktop R6 header spans the window");
   assert.equal(await page.locator(".ptg-brand-wide-logo").isVisible(),false);
  }else assert.equal(await page.locator(".ptg-universal-app-rail").isVisible(),false);
  await page.close();
 }
 console.log("PASS PTG menu text dimensions and desktop browser R6 top bar");
}finally{await browser.close();}
