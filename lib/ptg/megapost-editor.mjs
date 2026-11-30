// Remove edge-connected near-white background, not disconnected white details.
export function removeEdgeWhite(data,w,h,tolerance=24,protectWhite=false){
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
 const limit=Math.max(2,Math.min(30,Number(tolerance)||0)),edgeLimit=protectWhite?1:Math.max(3,Math.min(12,limit*.6));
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
 return protectWhite?out:refineMatte(out,w,h,bg,limit);
}
// Conservative one-pixel fringe refinement: only soften background-like pixels
// adjacent to removed alpha and a significantly more contrasting foreground.
function refineMatte(data,w,h,bg,limit){
 const out=new Uint8ClampedArray(data);
 const distance=i=>Math.max(...bg.map((v,ch)=>Math.abs(data[i*4+ch]-v)));
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=y*w+x,p=i*4;
  if(!data[p+3])continue;
  const near=distance(i),neighbors=[i-1,i+1,i-w,i+w,i-w-1,i-w+1,i+w-1,i+w+1];
  const clear=neighbors.filter(j=>data[j*4+3]===0).length;
  if(!clear||near>limit+10)continue;
  if(clear>=7&&near<=limit+5){out[p+3]=0;continue;}
  const interior=neighbors.filter(j=>data[j*4+3]>0).map(distance);
  const high=Math.max(0,...interior);
  if(high<Math.max(near+12,limit+15))continue;
  const alpha=Math.max(.25,Math.min(1,near/high));
  if(alpha>=.9)continue;
  out[p+3]=Math.round(data[p+3]*alpha);
  for(let ch=0;ch<3;ch++)out[p+ch]=Math.round(Math.max(0,Math.min(255,(data[p+ch]-bg[ch]*(1-alpha))/alpha)));
 }
 return out;
}
// Explicit user-selected enclosed background (e.g. a kettle handle).
// No automatic global deletion of enclosed white details.
export function removeConnectedGap(data,w,h,x,y,tolerance=8){
 if(!(data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000||data.length!==w*h*4)throw Error("Invalid photo pixels");
 if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||x>=w||y<0||y>=h)throw Error("Choose a point within the photo.");
 const n=w*h,seed=y*w+x,base=seed*4;
 if(!data[base+3])throw Error("This area is already transparent.");
 const bg=[data[base],data[base+1],data[base+2]],limit=Math.max(2,Math.min(24,Number(tolerance)||0));
 if(Math.min(...bg)<185||Math.max(...bg)-Math.min(...bg)>75)throw Error("Select a light background area, not the product.");
 const out=new Uint8ClampedArray(data),seen=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
 function enqueue(i,from=-1){
  if(seen[i])return;seen[i]=1;
  const p=i*4;if(!data[p+3]||bg.some((v,ch)=>Math.abs(data[p+ch]-v)>limit))return;
  if(from>=0&&bg.some((_,ch)=>Math.abs(data[p+ch]-data[from*4+ch])>Math.max(3,limit*.7)))return;
  queue[tail++]=i;
 }
 enqueue(seed);
 while(head<tail){
  if(tail>n*.25)throw Error("Selected area is too large; lower sensitivity or choose a smaller gap.");
  const i=queue[head++],ix=i%w;
  if(ix)enqueue(i-1,i);if(ix<w-1)enqueue(i+1,i);if(i>=w)enqueue(i-w,i);if(i<n-w)enqueue(i+w,i);
 }
 for(let i=0;i<tail;i++)out[queue[i]*4+3]=0;
 return refineMatte(out,w,h,bg,limit);
}
// Feather only the silhouette, never interior white product surfaces. Use
// foreground RGB for newly covered pixels instead of restoring the white matte.
export function smoothCutout(data,w,h){
 if(!(data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000||data.length!==w*h*4)throw Error("Invalid photo pixels");
 const out=new Uint8ClampedArray(data);
 if(Math.min(w,h)<64)return out;
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=y*w+x,p=i*4,a=data[p+3];
  const l=data[(i-1)*4+3]===0,r=data[(i+1)*4+3]===0,t=data[(i-w)*4+3]===0,b=data[(i+w)*4+3]===0;
  // Only staircase/corner transitions, not long straight edges.
  if(l===r||t===b)continue;
  if(a===255){out[p+3]=224;continue;}
  if(a===0){
   const solid=[l?i+1:i-1,t?i+w:i-w].filter(j=>data[j*4+3]>=224);
   if(solid.length!==2)continue;
   for(let ch=0;ch<3;ch++)out[p+ch]=Math.round((data[solid[0]*4+ch]+data[solid[1]*4+ch])/2);
   out[p+3]=32;
  }
 }
 return out;
}
// Preserve original dimensions whenever the working-set budget permits.
// A strict automatic pass protects nearly-white appliance casing. Higher
// sensitivity remains available by explicit manual request.
export function preserveWhiteCutout(data,w,h,tolerance=4){
 return removeEdgeWhite(data,w,h,Math.min(4,tolerance),true);
}
export function photoWorkingSize(w,h){
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000)throw Error("Invalid photo dimensions");
 const factor=Math.min(1,4096/Math.max(w,h),Math.sqrt(12000000/(w*h)));
 return [Math.max(1,Math.round(w*factor)),Math.max(1,Math.round(h*factor))];
}
export function adaptiveLogoPanel(inkLuminance,backgroundLuminance){
 const contrast=(a,b)=>(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 if(contrast(inkLuminance,backgroundLuminance)>=3)return "none";
 return contrast(inkLuminance,1)>=contrast(inkLuminance,0)?"light":"dark";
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
