import test from "node:test";
import assert from "node:assert/strict";
import {enhanceProductPixels,neutralPhotoAdjustments,autoPhotoAdjustments,validPhotoAdjustments,removeEdgeWhite,removeConnectedGap,preserveWhiteCutout,prepareProductCutout,restoreThinEdgeBreaks,cutoutStatus,smartProductLayout,smoothCutout,photoWorkingSize,adaptiveLogoPanel,clampLayer,resizeLayer,layerDefaults,validLayers} from "./megapost-editor.mjs";
test("edge-connected background becomes real alpha; enclosed white product detail stays opaque",()=>{
 const w=5,h=5,d=new Uint8ClampedArray(w*h*4).fill(255);
 for(let y=1;y<=3;y++)for(let x=1;x<=3;x++)if(x!==2||y!==2){let i=(y*w+x)*4;d[i]=20;d[i+1]=30;d[i+2]=40;}
 const out=removeEdgeWhite(d,w,h,24);
 assert.equal(out[3],0);assert.equal(out[(2*w+2)*4+3],255);assert.equal(out[(w+1)*4+3],255);assert.equal(d[3],255);
 assert.throws(()=>removeEdgeWhite(d,3,4));
});
test("layer geometry stays inside the canvas",()=>{
 assert.equal(validLayers(layerDefaults),true);
 assert.deepEqual(clampLayer({x:-1,y:2,w:.5,h:.3}),{x:0,y:.7,w:.5,h:.3});
 assert.equal(validLayers({...layerDefaults,photo:{x:1,y:1,w:.5,h:.4}}),false);
});

test("locked resizing preserves ratio and top-left point at canvas bounds",()=>{
 const layer={x:.2,y:.25,w:.4,h:.2};
 const resized=resizeLayer(layer,1,1,true);
 assert.equal(resized.x,layer.x);
 assert.equal(resized.y,layer.y);
 assert.equal(resized.w,.8);
 assert.equal(resized.h,.4);
 assert.equal(resizeLayer(layer,.4,.15,true,"height").w,.3);
});

test("border-aware cutout preserves a white appliance with subtle tonal boundary",()=>{
 const w=9,h=9,d=new Uint8ClampedArray(w*h*4).fill(255);
 for(let y=2;y<7;y++)for(let x=2;x<7;x++){const p=(y*w+x)*4;d[p]=245;d[p+1]=245;d[p+2]=245;}
 const result=removeEdgeWhite(d,w,h,8);
 assert.equal(result[3],0);assert.equal(result[(4*w+4)*4+3],255);
 assert.equal(result[(2*w+2)*4+3],255);assert.equal(d[3],255);
});
test("ambiguous almost-all-white photo remains intact instead of disappearing",()=>{
 const d=new Uint8ClampedArray(100*4).fill(255);
 assert.deepEqual(removeEdgeWhite(d,10,10,8),d);
});

test("pale blue background is removed while white appliance and gray outline remain",()=>{
 const w=12,h=10,d=new Uint8ClampedArray(w*h*4);
 for(let i=0;i<w*h;i++)d.set([227,238,251,255],i*4);
 for(let y=2;y<8;y++)for(let x=3;x<9;x++)d.set(x===3||x===8||y===2||y===7?[180,190,201,255]:[255,255,255,255],(y*w+x)*4);
 const out=removeEdgeWhite(d,w,h,8);
 assert.equal(out[3],0);assert.equal(out[(4*w+5)*4+3],255);
 assert.equal(out[(2*w+3)*4+3],255);assert.equal(d[3],255);
});

test("selected enclosed handle gap clears without removing disconnected white product detail",()=>{
 const w=18,h=14,d=new Uint8ClampedArray(w*h*4);
 for(let y=2;y<12;y++)for(let x=2;x<16;x++)d.set([90,105,120,255],(y*w+x)*4);
 for(let y=4;y<10;y++)for(let x=4;x<7;x++)d.set([227,238,251,255],(y*w+x)*4);
 for(let y=4;y<10;y++)for(let x=10;x<14;x++)d.set([227,238,251,255],(y*w+x)*4);
 const out=removeConnectedGap(d,w,h,5,6,8);
 assert.equal(out[(6*w+5)*4+3],0);assert.equal(out[(6*w+11)*4+3],255);
 assert.equal(out[(6*w+7)*4+3],255);assert.equal(d[(6*w+5)*4+3],255);
 assert.throws(()=>removeConnectedGap(d,w,h,8,6,8),/light background/);
 assert.throws(()=>removeConnectedGap(new Uint8ClampedArray(w*h*4).fill(255),w,h,5,6,8),/too large/);
});
test("soft fringe transitions use partial alpha and remove light isolated specks",()=>{
 const w=14,h=14,d=new Uint8ClampedArray(w*h*4).fill(255);
 for(let y=3;y<11;y++)for(let x=3;x<11;x++)d.set([80,100,120,255],(y*w+x)*4);
 for(let y=4;y<10;y++)d.set([245,245,245,255],(y*w+2)*4);
 d.set([245,245,245,255],(2*w+12)*4);
 const out=removeEdgeWhite(d,w,h,8);
 assert.ok(out[(6*w+2)*4+3]>0&&out[(6*w+2)*4+3]<255);
 assert.equal(out[(6*w+3)*4+3],255);
 assert.equal(out[(2*w+12)*4+3],0);
});

test("source dimensions retained within high-resolution processing budget",()=>{
 assert.deepEqual(photoWorkingSize(3200,2400),[3200,2400]);
 assert.deepEqual(photoWorkingSize(240,160),[240,160]);
 const [w,h]=photoWorkingSize(6000,4000);assert.ok(w<=4096&&w*h<=12010000);assert.ok(Math.abs(w/h-1.5)<.001);
});
test("staircase silhouette feathering does not restore white matte or erase product center",()=>{
 const w=80,h=80,d=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)d.set(x>=y&&x<70&&y>8?[40,70,100,255]:[255,255,255,0],(y*w+x)*4);
 const out=smoothCutout(d,w,h);
 assert.equal(out[(30*w+50)*4+3],255);
 assert.ok(out[(30*w+30)*4+3]>160&&out[(30*w+30)*4+3]<255);
 assert.ok(out[(30*w+29)*4+3]>0&&out[(30*w+29)*4+3]<100);
 assert.deepEqual(Array.from(out.slice((30*w+29)*4,(30*w+29)*4+3)),[40,70,100]);
 assert.equal(d[(30*w+29)*4+3],0);
 assert.equal(out[3],0);
});
test("logo panel chooses contrast without recoloring brand",()=>{
 assert.equal(adaptiveLogoPanel(.02,.01),"light");
 assert.equal(adaptiveLogoPanel(.9,.95),"dark");
 assert.equal(adaptiveLogoPanel(.03,.9),"none");
});

test("strict automatic removal preserves low-contrast white casing where a broad flood would eat the outline",()=>{
 const w=100,h=80,d=new Uint8ClampedArray(w*h*4).fill(255);
 for(let y=20;y<60;y++)for(let x=15;x<85;x++)d.set([252,252,252,255],(y*w+x)*4);
 for(let y=45;y<56;y++)for(let x=20;x<80;x++)d.set([90,95,100,255],(y*w+x)*4);
 const out=preserveWhiteCutout(d,w,h,8);
 assert.equal(out[3],0);
 assert.equal(out[(20*w+15)*4+3],255);
 assert.equal(out[(25*w+30)*4+3],255);
 assert.equal(out[(50*w+50)*4+3],255);
 assert.equal(d[3],255);
});

test("narrow edge feathering preserves white casing RGB and interior opacity",()=>{
 const w=120,h=100,d=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)d.set(x>=20+Math.floor(y/4)&&x<100&&y>15&&y<80?[248,249,250,255]:[255,255,255,0],(y*w+x)*4);
 const out=smoothCutout(d,w,h);
 const interior=(50*w+60)*4,edge=(50*w+32)*4,outer=(50*w+31)*4;
 assert.deepEqual(Array.from(out.slice(interior,interior+4)),[248,249,250,255]);
 assert.ok(out[edge+3]>160&&out[edge+3]<255);
 assert.ok(out[outer+3]>0&&out[outer+3]<100);
 assert.deepEqual(Array.from(out.slice(outer,outer+3)),[248,249,250]);
 assert.equal(d[outer+3],0);
});

test("safe matte adapts to a white studio gradient without bleaching a white appliance",()=>{
 const w=240,h=160,d=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const gray=Math.round(240+12*x/(w-1)+2*y/(h-1));d.set([gray,gray,gray,255],(y*w+x)*4);
 }
 for(let y=40;y<120;y++)for(let x=55;x<185;x++)d.set([255,255,255,255],(y*w+x)*4);
 for(let y=95;y<115;y++)for(let x=65;x<175;x++)d.set([80,90,100,255],(y*w+x)*4);
 const out=prepareProductCutout(d,w,h,8,true);
 assert.equal(out[(15*w+15)*4+3],0);
 assert.equal(out[(130*w+220)*4+3],0);
 assert.deepEqual(Array.from(out.slice((70*w+120)*4,(70*w+120)*4+4)),[255,255,255,255]);
 assert.deepEqual(Array.from(out.slice((104*w+120)*4,(104*w+120)*4+4)),[80,90,100,255]);
 assert.equal(cutoutStatus(out,w,h),"clean");
 assert.equal(cutoutStatus(d,w,h),"review");
});
test("already-transparent catalog artwork is preserved exactly, including existing soft edges",()=>{
 const w=80,h=80,d=new Uint8ClampedArray(w*h*4);
 for(let y=15;y<65;y++)for(let x=15;x<65;x++)d.set([249,250,251,x===15?80:255],(y*w+x)*4);
 assert.deepEqual(prepareProductCutout(d,w,h),d);
});
test("smart arrangement leaves non-product layers alone and separates the photo and details",()=>{
 const base=structuredClone(layerDefaults);
 for(const [ratio,photo] of [[1,3],[.56,3],[1.91,.55],[1,.45]]){
  const l=smartProductLayout(base,ratio,photo);
  assert.ok(validLayers(l));for(const k of ["logo","headline","subtitle","period","price","footer"])assert.deepEqual(l[k],base[k]);
  const p=l.photo,d=l.details;
  assert.ok(p.x+p.w<=d.x||d.x+d.w<=p.x||p.y+p.h<=d.y||d.y+d.h<=p.y);
  assert.ok(p.y>=base.period.y+base.period.h&&d.y>=base.period.y+base.period.h);
  assert.ok(p.y+p.h<=base.price.y&&d.y+d.h<=base.price.y);
 }
 assert.equal(smartProductLayout({...base,price:{...base.price,y:.5}},1,2),null);
 assert.deepEqual(base,layerDefaults);
});

test("repair a sustained narrow white casing break without filling an enclosed handle hole or broad gap",()=>{
 const w=500,h=500,source=new Uint8ClampedArray(w*h*4).fill(255),mask=new Uint8ClampedArray(source);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=(y*w+x)*4;mask[p+3]=x>=60&&x<440&&y>=180&&y<320?255:0;}
 for(let y=190;y<280;y++)for(let x=61;x<71;x++)mask[(y*w+x)*4+3]=0;
 for(let y=210;y<250;y++)for(let x=200;x<220;x++)mask[(y*w+x)*4+3]=0;
 for(let y=200;y<270;y++)for(let x=420;x<439;x++)mask[(y*w+x)*4+3]=0;
 const fixed=restoreThinEdgeBreaks(mask,source,w,h);
 assert.equal(fixed[(230*w+65)*4+3],255);
 assert.equal(fixed[(230*w+210)*4+3],0);
 assert.equal(fixed[(230*w+430)*4+3],0);
 assert.equal(fixed[(230*w+59)*4+3],0);
 assert.equal(mask[(230*w+65)*4+3],0);
});

test("photo enhancement increases detail contrast without changing the original or alpha",()=>{
 const w=40,h=40,d=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const v=x<20?190:210;d.set([v,v,v,x>=4&&x<36&&y>=4&&y<36?255:0],(y*w+x)*4);
 }
 const source=new Uint8ClampedArray(d),a=enhanceProductPixels(d,w,h,{...neutralPhotoAdjustments,sharpness:100,clarity:60});
 const left=(20*w+19)*4,right=(20*w+20)*4;
 assert.ok(a[right]-a[left]>d[right]-d[left]);
 assert.deepEqual(d,source);
 for(let i=3;i<d.length;i+=4)assert.equal(a[i],d[i]);
 assert.deepEqual(a.slice((20*w+4)*4,(20*w+4)*4+4),d.slice((20*w+4)*4,(20*w+4)*4+4));
 assert.deepEqual(enhanceProductPixels(d,w,h,neutralPhotoAdjustments),d);
 assert.deepEqual(enhanceProductPixels(d,w,h,autoPhotoAdjustments),enhanceProductPixels(d,w,h,autoPhotoAdjustments));
 assert.equal(validPhotoAdjustments({...neutralPhotoAdjustments,clarity:101}),false);
 assert.throws(()=>enhanceProductPixels(d,w,h,{...neutralPhotoAdjustments,brightness:NaN}));
});
test("luminance enhancement preserves product color differences and transparent pixels",()=>{
 const w=12,h=12,d=new Uint8ClampedArray(w*h*4);
 for(let i=0;i<w*h;i++)d.set([100,130,150,255],i*4);
 d.set([255,255,255,0],0);
 d.set([240,245,250,127],4);
 const out=enhanceProductPixels(d,w,h,{...neutralPhotoAdjustments,brightness:40,contrast:10});
 assert.deepEqual(out.slice(0,8),d.slice(0,8));
 const p=(6*w+6)*4;assert.equal(out[p+1]-out[p],30);assert.equal(out[p+2]-out[p],50);
 assert.ok(out[p]>d[p]);
});
