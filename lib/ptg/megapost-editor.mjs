// Remove edge-connected near-white background, not disconnected white details.
export function removeEdgeWhite(data,w,h,tolerance=24){
 if(!(data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000||data.length!==w*h*4)throw Error("Invalid photo pixels");
 const out=new Uint8ClampedArray(data),n=w*h,seen=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
 // Compare against the actual border color rather than all bright pixels.
 // Strict default preserves white surfaces separated by subtle tonal edges.
 const samples=[];
 for(let x=0;x<w;x+=Math.max(1,Math.floor(w/64))){samples.push(x,(h-1)*w+x);}
 for(let y=0;y<h;y+=Math.max(1,Math.floor(h/64))){samples.push(y*w,y*w+w-1);}
 const bright=samples.filter(i=>{const p=i*4;return data[p+3]>0&&Math.min(data[p],data[p+1],data[p+2])>=195&&Math.max(data[p],data[p+1],data[p+2])-Math.min(data[p],data[p+1],data[p+2])<=60;});
 if(bright.length<samples.length*.55)return out;
 const bg=[0,1,2].map(ch=>{const values=bright.map(i=>data[i*4+ch]).sort((a,b)=>a-b);return values[Math.floor(values.length/2)];});
 const limit=Math.max(2,Math.min(30,Number(tolerance)||0)),edgeLimit=Math.max(3,Math.min(12,limit*.6));
 // Require a dominant matching border color rather than masking an irregular scene.
 const matching=bright.filter(i=>bg.every((v,ch)=>Math.abs(data[i*4+ch]-v)<=limit));
 if(matching.length<samples.length*.55)return out;
 function enqueue(i,from=-1){
  if(seen[i])return;
  const p=i*4;
  if(data[p+3]!==0){
   if([0,1,2].some(ch=>Math.abs(data[p+ch]-bg[ch])>limit))return;
   if(from>=0&&[0,1,2].some(ch=>Math.abs(data[p+ch]-data[from*4+ch])>edgeLimit))return;
  }
  seen[i]=1;queue[tail++]=i;
 }
 for(let x=0;x<w;x++){enqueue(x);enqueue((h-1)*w+x);}
 for(let y=0;y<h;y++){enqueue(y*w);enqueue(y*w+w-1);}
 while(head<tail){const i=queue[head++],x=i%w;if(x)enqueue(i-1,i);if(x<w-1)enqueue(i+1,i);if(i>=w)enqueue(i-w,i);if(i<n-w)enqueue(i+w,i);}
 // An almost completely removed image is an unsafe mask: retain the original.
 if(tail/n>.9)return out;
 for(let i=0;i<tail;i++)out[queue[i]*4+3]=0;
 return out;
}
export const layerDefaults=Object.freeze({
 logo:{x:.16,y:.025,w:.68,h:.105},headline:{x:.15,y:.15,w:.70,h:.185},subtitle:{x:.18,y:.335,w:.64,h:.045},period:{x:.24,y:.39,w:.52,h:.052},
 photo:{x:.30,y:.45,w:.64,h:.38},details:{x:.065,y:.49,w:.23,h:.29},price:{x:.17,y:.835,w:.66,h:.075},footer:{x:.035,y:.92,w:.93,h:.075}
});
export const layerKeys=Object.keys(layerDefaults);
export function clampLayer(r){const w=Math.max(.05,Math.min(1,Number(r.w)||.1)),h=Math.max(.025,Math.min(1,Number(r.h)||.1));return {x:Math.max(0,Math.min(1-w,Number(r.x)||0)),y:Math.max(0,Math.min(1-h,Number(r.y)||0)),w,h};}
export function validLayers(l){return !!l&&layerKeys.every(k=>{const r=l[k];return r&&["x","y","w","h"].every(a=>typeof r[a]==="number"&&Number.isFinite(r[a]))&&r.x>=0&&r.y>=0&&r.w>=.05&&r.h>=.025&&r.x+r.w<=1.000001&&r.y+r.h<=1.000001;});}
export function resizeLayer(rect,width,height,aspectLocked=false,axis="width"){
 const maxWidth=1-rect.x,maxHeight=1-rect.y;
 if(!aspectLocked)return {...rect,w:Math.max(.05,Math.min(maxWidth,width)),h:Math.max(.025,Math.min(maxHeight,height))};
 const minimum=Math.max(.05/rect.w,.025/rect.h);
 const maximum=Math.min(maxWidth/rect.w,maxHeight/rect.h);
 const requested=axis==="height"?height/rect.h:width/rect.w;
 const scale=Math.max(minimum,Math.min(maximum,requested));
 return {...rect,w:Math.min(maxWidth,rect.w*scale),h:Math.min(maxHeight,rect.h*scale)};
}
