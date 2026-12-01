const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch();
 try{
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:900}});
  const root=path.resolve('bundle'),origin='https://branchline-staging.github.io';
  const external=[];
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin){external.push(u.origin);return route.abort();}
    let file=path.resolve(root,'.'+decodeURIComponent(u.pathname));
    if(!file.startsWith(root+path.sep))return route.abort();
    if(fs.existsSync(file)&&fs.statSync(file).isDirectory())file=path.join(file,'index.html');
    if(!fs.existsSync(file))return route.fulfill({status:404,body:'Not found'});
    const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.json':'application/json','.txt':'text/plain','.woff2':'font/woff2','.webmanifest':'application/json'};
    return route.fulfill({path:file,contentType:types[path.extname(file)]||'application/octet-stream'});
  });
  const page=await context.newPage();
  await page.goto(origin+'/branchline/apps/persistent/');
  const header=page.locator('#workspace-header');
  async function open(id){
   await header.locator('#workspace-apps button[data-app="'+id+'"]').click();
   return page.frameLocator('iframe[data-app="'+id+'"]');
  }
  const ptg=await open('ptg');await ptg.getByText('DEMO · SAMPLE PRODUCTS ONLY',{exact:true}).waitFor({timeout:25000});
  const sales=await open('sales');await sales.getByRole('region',{name:'Executive Management Dashboard'}).waitFor({timeout:30000});assert.equal(await sales.locator('#demo-role').inputValue(),'admin');
  for(const [id,name] of [['megaframe','MegaFrame'],['flyer','MegaFlyer']]){
   const frame=await open(id);await frame.getByRole('heading',{name:name+' Studio · Local sample workshop'}).waitFor();
   const canvas=frame.locator('canvas');await canvas.waitFor();
   await frame.getByRole('button',{name:'Export marked sample PNG'}).waitFor();
  }
  const post=await open('megapost');await post.getByRole('heading',{name:'MegaPost Studio · Local sample editor'}).waitFor();
  await post.getByRole('region',{name:'Canvas editor'}).waitFor();
  await post.getByRole('button',{name:'Export watermarked sample PNG'}).waitFor();
  await page.locator('#workspace-account > summary').click();
  await page.locator('#workspace-account-tools > summary').click();
  await page.locator('#workspace-desk').click();
  const desk=page.frameLocator('iframe[data-app="desk"]');await desk.getByRole('heading',{name:'Data Desk · Local review'}).waitFor();
  await desk.getByRole('button',{name:'Review built-in sample'}).click();
  await desk.getByRole('heading',{name:'2 valid sample products'}).waitFor();
  assert.equal(await page.locator('iframe[data-app]').count(),6);
  await open('sales');await sales.getByRole('region',{name:'Executive Management Dashboard'}).waitFor();
  assert.equal(await sales.locator('#demo-role').inputValue(),'admin');
  console.log('PASS: all six local modes and local catalog dry run; no staging credentials used. External requests were blocked by the test.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
