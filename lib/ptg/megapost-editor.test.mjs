import test from "node:test";
import assert from "node:assert/strict";
import {removeEdgeWhite,clampLayer,resizeLayer,layerDefaults,validLayers} from "./megapost-editor.mjs";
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
