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
 // A narrow Gaussian coverage filter smooths both shallow staircases and corners.
 // Never blur the RGB of opaque appliance surfaces or use RGB from clear pixels.
 for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
  const i=y*w+x,p=i*4,a=data[p+3];
  if(data[p-4+3]===a&&data[p+4+3]===a&&data[(i-w)*4+3]===a&&data[(i+w)*4+3]===a&&data[(i-w-1)*4+3]===a&&data[(i-w+1)*4+3]===a&&data[(i+w-1)*4+3]===a&&data[(i+w+1)*4+3]===a)continue;
  let min=255,max=0,coverage=0,weight=0,red=0,green=0,blue=0;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
   const q=(i+dy*w+dx)*4,alpha=data[q+3],k=(dx===0?2:1)*(dy===0?2:1);
   min=Math.min(min,alpha);max=Math.max(max,alpha);coverage+=k*alpha;
   if(alpha>=224){const v=k*alpha;weight+=v;red+=v*data[q];green+=v*data[q+1];blue+=v*data[q+2];}
  }
  if(min!==0||max<224||!weight)continue;
  const next=Math.round(a*.35+coverage/16*.65);
  if(a===0){if(next<16)continue;out[p]=Math.round(red/weight);out[p+1]=Math.round(green/weight);out[p+2]=Math.round(blue/weight);}
  if(a===255&&next>=250)continue;
  out[p+3]=next;
 }
 return out;
}
// Preserve original dimensions whenever the working-set budget permits.
// A strict automatic pass protects nearly-white appliance casing. Higher
// sensitivity remains available by explicit manual request.
// Fit a gently varying studio-white matte using corner samples and validate
// against the entire perimeter. This is only a detection image: original RGB
// is retained. Never apply a guessed matte to a textured/colored scene.
function flattenStudioMatte(data,w,h){
 if(w<32||h<32)return null;
 const radius=Math.max(2,Math.min(8,Math.floor(Math.min(w,h)/20)));
 const corner=(x,y)=>{
  const channels=[[],[],[]];
  for(let dy=0;dy<radius;dy++)for(let dx=0;dx<radius;dx++){
   const p=((y+dy)*w+x+dx)*4;if(data[p+3]!==255)return null;
   for(let k=0;k<3;k++)channels[k].push(data[p+k]);
  }
  return channels.map(v=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)]);
 };
 const corners=[corner(0,0),corner(w-radius,0),corner(0,h-radius),corner(w-radius,h-radius)];
 if(corners.some(v=>!v||Math.min(...v)<225||Math.max(...v)-Math.min(...v)>18))return null;
 const range=Math.max(...[0,1,2].map(k=>Math.max(...corners.map(v=>v[k]))-Math.min(...corners.map(v=>v[k]))));
 if(range<5||range>32)return null;
 const bg=(x,y,k)=>{const u=x/(w-1),v=y/(h-1);return (1-v)*((1-u)*corners[0][k]+u*corners[1][k])+v*((1-u)*corners[2][k]+u*corners[3][k]);};
 let matches=0,total=0;
 const sample=(x,y)=>{total++;const p=(y*w+x)*4;if(data[p+3]===255&&[0,1,2].every(k=>Math.abs(data[p+k]-bg(x,y,k))<=4))matches++;};
 for(let x=0;x<w;x+=Math.max(1,Math.floor(w/96))){sample(x,0);sample(x,h-1);}
 for(let y=0;y<h;y+=Math.max(1,Math.floor(h/96))){sample(0,y);sample(w-1,y);}
 if(matches/total<.94)return null;
 const flat=new Uint8ClampedArray(data);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const p=(y*w+x)*4;
  // Use a neutral middle value so both lighter and darker casing remain
  // distinguishable from the fitted background.
  for(let k=0;k<3;k++)flat[p+k]=Math.round(242+data[p+k]-bg(x,y,k));
 }
 return flat;
}
export function preserveWhiteCutout(data,w,h,tolerance=4){
 const strict=removeEdgeWhite(data,w,h,Math.min(4,tolerance),true);
 const flat=flattenStudioMatte(data,w,h);if(!flat)return strict;
 const adaptive=removeEdgeWhite(flat,w,h,2,true);
 let originalRemoved=0,adaptiveRemoved=0,unsafe=0,foreground=0;
 for(let p=0;p<data.length;p+=4){
  if(strict[p+3]===0)originalRemoved++;
  if(adaptive[p+3]===0){adaptiveRemoved++;if(strict[p+3]!==0&&Math.max(Math.abs(flat[p]-242),Math.abs(flat[p+1]-242),Math.abs(flat[p+2]-242))>3)unsafe++;}
  else if(Math.max(Math.abs(flat[p]-242),Math.abs(flat[p+1]-242),Math.abs(flat[p+2]-242))>=8)foreground++;
 }
 const n=w*h;
 if(unsafe||foreground<n*.005||adaptiveRemoved/n>.9||adaptiveRemoved-originalRemoved<n*.04)return strict;
 const out=new Uint8ClampedArray(data);
 for(let p=3;p<data.length;p+=4)out[p]=adaptive[p];
 return out;
}
// Restore only narrow, sustained casing-edge breaks bracketed by a thin
// surviving outer strip and solid product interior. Do not fill enclosed
// handle holes, wide gaps, or isolated short runs. Restore original pixels.
export function restoreThinEdgeBreaks(mask,source,w,h){
 const maxGap=Math.min(12,Math.max(2,Math.round(Math.min(w,h)*.025)));
 if(Math.min(w,h)<64)return mask;
 const out=new Uint8ClampedArray(mask);
 let repaired=0;
 for(const vertical of [false,true]){
  const rows=vertical?w:h,cols=vertical?h:w;
  const idx=(r,c)=>4*(vertical?c*w+r:r*w+c);
  for(const reverse of [false,true]){
   const at=(r,c)=>idx(r,reverse?cols-1-c:c);
   let chain=[];
   const flush=()=>{
    if(chain.length>=Math.max(14,maxGap*2)){
     for(const {r,start,end} of chain)for(let c=start;c<end;c++){
      const p=at(r,c);if(mask[p+3]===0&&source[p+3]===255&&Math.min(source[p],source[p+1],source[p+2])>=235&&Math.max(source[p],source[p+1],source[p+2])-Math.min(source[p],source[p+1],source[p+2])<=18){out.set(source.subarray(p,p+4),p);repaired++;}
     }
    }
    chain=[];
   };
   for(let r=0;r<rows;r++){
    let first=0;while(first<cols&&mask[at(r,first)+3]<128)first++;
    let start=first;while(start<cols&&mask[at(r,start)+3]>=128)start++;
    let end=start;while(end<cols&&mask[at(r,end)+3]<128&&end-start<=maxGap)end++;
    const strip=start-first,gap=end-start;
    let interior=end;while(interior<cols&&interior-end<maxGap*2&&mask[at(r,interior)+3]>=128)interior++;
    let white=true;for(let c=start;c<end;c++){const p=at(r,c);if(source[p+3]!==255||Math.min(source[p],source[p+1],source[p+2])<235||Math.max(source[p],source[p+1],source[p+2])-Math.min(source[p],source[p+1],source[p+2])>18){white=false;break;}}
    const previous=chain[chain.length-1];
    if(first===cols||strip<1||strip>4||gap<1||gap>maxGap||interior-end<maxGap*2||!white){flush();continue;}
    if(previous&&(Math.abs(previous.start-start)>2||Math.abs(previous.end-end)>2))flush();
    chain.push({r,start,end});
   }
   flush();
  }
 }
 return repaired>w*h*.015?mask:out;
}
// Avoid re-cutting or re-feathering catalog PNGs that already have usable alpha.
// Opaque originals remain available for comparison and manual outline repair.
export function prepareProductCutout(data,w,h,tolerance=8,protect=true){
 if(!(data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000||data.length!==w*h*4)throw Error("Invalid photo pixels");
 let clear=0,opaque=0;for(let p=3;p<data.length;p+=4){if(data[p]===0)clear++;if(data[p]===255)opaque++;}
 if(clear>=w*h*.01&&opaque>=w*h*.005)return new Uint8ClampedArray(data);
 const mask=protect?restoreThinEdgeBreaks(preserveWhiteCutout(data,w,h,tolerance),data,w,h):removeEdgeWhite(data,w,h,tolerance);
 return smoothCutout(mask,w,h);
}
export function cutoutStatus(data,w,h){
 let clear=0,edge=0,total=0,opaque=0;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const a=data[(y*w+x)*4+3];if(a<=12)clear++;if(a>=240)opaque++;
  if(x===0||y===0||x===w-1||y===h-1){total++;if(a>12)edge++;}
 }
 if(opaque<w*h*.005)return "review";
 return clear<w*h*.015||edge/Math.max(1,total)>.2?"review":"clean";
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
 photo:{x:.40,y:.455,w:.55,h:.355},details:{x:.055,y:.475,w:.315,h:.315},price:{x:.17,y:.835,w:.66,h:.075},footer:{x:.035,y:.92,w:.93,h:.075}
});
export const layerKeys=Object.keys(layerDefaults);
// Fit only the product and details into a reserved band between header and price.
// Explicit invocation keeps intentionally arranged/saved designs untouched.
export function smartProductLayout(layers,canvasRatio=1,photoRatio=1){
 if(!validLayers(layers)||!Number.isFinite(canvasRatio)||canvasRatio<=0||!Number.isFinite(photoRatio)||photoRatio<=0)return null;
 const top=Math.max(...["logo","headline","subtitle","period"].map(k=>layers[k].y+layers[k].h))+.02;
 const bottom=Math.min(layers.price.y,layers.footer.y)-.025;
 const h=bottom-top;if(h<.16)return null;
 const stacked=canvasRatio<.83&&photoRatio>1.2&&h>=.28;
 if(stacked){
  const ph=h*.56,gap=.018;
  return {...layers,photo:{x:.085,y:top,w:.83,h:ph},details:{x:.065,y:top+ph+gap,w:.87,h:h-ph-gap}};
 }
 const dw=photoRatio<.78?.40:canvasRatio>1.35?.36:.315,gap=.035;
 return {...layers,details:{x:.055,y:top,w:dw,h},photo:{x:.055+dw+gap,y:top,w:.945-(.055+dw+gap),h}};
}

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

// Non-destructive luminance enhancement; never sharpen through transparent
// boundaries or synthesize missing product details. Settings persist per design.
export const neutralPhotoAdjustments=Object.freeze({sharpness:0,clarity:0,contrast:0,brightness:0});
export const autoPhotoAdjustments=Object.freeze({sharpness:55,clarity:25,contrast:5,brightness:0});
export function validPhotoAdjustments(value){
 return !!value&&typeof value==="object"&&!Array.isArray(value)&&
 ["sharpness","clarity","contrast","brightness"].every(k=>Number.isFinite(value[k])&&
 value[k]<=(k==="sharpness"||k==="clarity"?100:50)&&value[k]>=(k==="sharpness"||k==="clarity"?0:-50));
}
export function enhanceProductPixels(data,w,h,settings=neutralPhotoAdjustments){
 if(!(data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w*h>30000000||data.length!==w*h*4||!validPhotoAdjustments(settings))throw Error("Invalid photo enhancement settings");
 const out=new Uint8ClampedArray(data);
 if(!Object.values(settings).some(Boolean))return out;
 const n=w*h,lum=new Float32Array(n);
 for(let i=0;i<n;i++){const p=i*4;lum[i]=data[p]*.2126+data[p+1]*.7152+data[p+2]*.0722;}
 const clamp=(v,low,high)=>Math.max(low,Math.min(high,v));
 const sharp=settings.sharpness/100,clarity=settings.clarity/100,contrast=1+settings.contrast/100*.7,bright=settings.brightness*.4;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=y*w+x,p=i*4;if(data[p+3]<240)continue;
  const center=lum[i];let detail=0,local=0;
  // Require opaque samples on both sides; no new halo at a cutout boundary.
  if(sharp&&x>0&&x<w-1&&y>0&&y<h-1){
   const a=i-1,b=i+1,c=i-w,d=i+w;
   if(data[a*4+3]>=240&&data[b*4+3]>=240&&data[c*4+3]>=240&&data[d*4+3]>=240){
    const residual=center-(lum[a]+lum[b]+lum[c]+lum[d])/4;
    if(Math.abs(residual)>1.5)detail=clamp(residual*sharp*1.4,-23,23);
   }
  }
  const radius=Math.max(2,Math.min(6,Math.round(Math.min(w,h)/180)));
  if(clarity&&x>=radius&&x<w-radius&&y>=radius&&y<h-radius){
   const a=i-radius,b=i+radius,c=i-radius*w,d=i+radius*w;
   if(data[a*4+3]>=240&&data[b*4+3]>=240&&data[c*4+3]>=240&&data[d*4+3]>=240){
    const residual=center-(lum[a]+lum[b]+lum[c]+lum[d])/4;
    if(Math.abs(residual)>2)local=clamp(residual*clarity*.85,-13,13);
   }
  }
  // Add a common luminance delta to all RGB channels, preserving hue
  // whenever clipping would otherwise alter the product's color.
  const delta=clamp((center-128)*(contrast-1)+bright+detail+local,-40,40);
  const lo=-Math.min(data[p],data[p+1],data[p+2]),hi=255-Math.max(data[p],data[p+1],data[p+2]);
  const safe=clamp(delta,lo,hi);
  out[p]=Math.round(data[p]+safe);out[p+1]=Math.round(data[p+1]+safe);out[p+2]=Math.round(data[p+2]+safe);
 }
 return out;
}
