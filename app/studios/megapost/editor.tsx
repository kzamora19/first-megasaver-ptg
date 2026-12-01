"use client";
import {createPortal} from "react-dom";
import {validTextEditing,wordartsOf,newWordart,wordartLimit,WordartProperties,TextProperties,type TextEditing,type WordArt,type TextSource,type FooterKey} from "./text-editing";
import {useEffect,useRef,useState,type KeyboardEvent,type PointerEvent} from "react";
import {clampLayer,resizeLayer,layerKeys,layerDefaults,smartProductLayout,type LayerRect,type LayerKey} from "@/lib/ptg/megapost-editor.mjs";
type LayerOptions={hidden?:boolean;locked?:boolean;rotation?:number;opacity?:number;aspectLocked?:boolean;imageFit?:"fit"|"fill"};
export type BackgroundMode="gradient"|"solid"|"transparent";
const copyableLayers=["logo","headline","subtitle","photo","details"] as const;
type CopySource=(typeof copyableLayers)[number];
type LayerCopy={id:string;source:CopySource;rect:LayerRect};
const copyLimit=8;
export type PriceStyle={srpBackground:string;promoBackground:string;srpText:string;promoText:string;srpMode:BackgroundMode;promoMode:BackgroundMode;srpGradient:string;promoGradient:string;borderColor:string;borderWidth:number;radius:number;srpSize:number;promoSize:number;autoContrast:boolean};
export type PhotoBackdrop="cutout"|"blend"|"matched"|"spotlight";
export type LogoTreatment="auto"|"original"|"light"|"dark";
export type Design={textEditing?:TextEditing;photoSharpness?:number;backgroundArtwork?:string;customTemplateId?:string;photoBackdrop?:PhotoBackdrop;logoTreatment?:LogoTreatment;priceStyle?:PriceStyle;copies?:LayerCopy[];groups?:LayerKey[][];backgroundMode?:BackgroundMode;order?:LayerKey[];layerOptions?:Partial<Record<LayerKey,LayerOptions>>;layers:Record<LayerKey,LayerRect>;headline:string;subtitle:string;font:string;ink:string;accent:string;background:string;effect:"flat"|"shadow"|"outline";wordart:string;wordartColor:string;wordartX:number;wordartY:number};
export const initialDesign:Design={layers:structuredClone(layerDefaults),headline:"PAYDAY\nSULIT BUYS",subtitle:"Gawin nating sulit ang Payday mo!",font:"Arial Black",ink:"#ffffff",accent:"#ed101b",background:"#06378e",effect:"shadow",wordart:"",wordartColor:"#ffe447",wordartX:.65,wordartY:.48};
export function priceStyleOf(d:Design):PriceStyle{
 return d.priceStyle??{srpBackground:"#ffffff",promoBackground:d.accent,srpText:"#111111",promoText:"#ffffff",srpMode:"solid",promoMode:"solid",srpGradient:"#eeeeee",promoGradient:d.accent,borderColor:"#ffffff",borderWidth:0,radius:100,srpSize:100,promoSize:100,autoContrast:false};
}
function validPriceStyle(p:PriceStyle){
 return !!p&&typeof p==="object"&&[p.srpBackground,p.promoBackground,p.srpText,p.promoText,p.srpGradient,p.promoGradient,p.borderColor].every(c=>typeof c==="string"&&/^#[0-9a-f]{6}$/i.test(c))&&["solid","gradient","transparent"].includes(p.srpMode)&&["solid","gradient","transparent"].includes(p.promoMode)&&[p.borderWidth,p.radius,p.srpSize,p.promoSize].every(Number.isFinite)&&p.borderWidth>=0&&p.borderWidth<=12&&p.radius>=0&&p.radius<=100&&p.srpSize>=50&&p.srpSize<=150&&p.promoSize>=50&&p.promoSize<=150&&typeof p.autoContrast==="boolean";
}
export const fonts=["Arial Black","Arial","Impact","Georgia","Trebuchet MS","Verdana","Tahoma","Times New Roman","Courier New","Segoe UI","sans-serif","serif","cursive"];
export const wordarts=["","PAYDAY SULIT BUYS","MEGA SALE","SUPER SAVINGS","BIGGER & BRIGHTER HOLIDAYS","CHRISTMAS SPECIALS","NEW ARRIVAL","PRICE DROP","GRAB IT NOW","LAST DAY SALE"];
const names:Record<LayerKey,string>={logo:"Logo",headline:"Campaign title",subtitle:"Subtitle",period:"Promo period",photo:"Product photo",details:"Product details",price:"Price box",footer:"Footer / terms"};
export function validDesign(d:unknown):d is Design{
 const v=d as Design;
 if(!validTextEditing(v?.textEditing))return false;
 if(v?.backgroundArtwork!==undefined&&(typeof v.backgroundArtwork!=="string"||v.backgroundArtwork.length>2800000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v.backgroundArtwork)))return false;
 if(v?.customTemplateId!==undefined&&(typeof v.customTemplateId!=="string"||!/^[-a-f0-9]{36}$/.test(v.customTemplateId)))return false;
 if(v?.copies!==undefined){
  if(!Array.isArray(v.copies)||v.copies.length>copyLimit)return false;
  const ids=new Set<string>();
  for(const copy of v.copies){
   if(!copy||typeof copy.id!=="string"||!/^copy-[a-f0-9-]{36}$/.test(copy.id)||ids.has(copy.id)||!copyableLayers.includes(copy.source))return false;
   const rect=copy.rect;
   if(!rect||![rect.x,rect.y,rect.w,rect.h].every(Number.isFinite)||rect.x<0||rect.y<0||rect.w<.05||rect.h<.025||rect.x+rect.w>1.000001||rect.y+rect.h>1.000001)return false;
   ids.add(copy.id);
  }
 }
 if(v?.groups!==undefined){
  if(!Array.isArray(v.groups)||v.groups.length>layerKeys.length/2)return false;
  const members=new Set<LayerKey>();
  for(const group of v.groups){
   if(!Array.isArray(group)||group.length<2||group.length>layerKeys.length)return false;
   for(const layer of group){
    if(!layerKeys.includes(layer)||members.has(layer))return false;
    members.add(layer);
   }
  }
 }
 if(v?.photoSharpness!==undefined&&(!Number.isFinite(v.photoSharpness)||v.photoSharpness<0||v.photoSharpness>100))return false;
 if(v?.photoBackdrop!==undefined&&!["cutout","blend","matched","spotlight"].includes(v.photoBackdrop))return false;
 if(v?.logoTreatment!==undefined&&!["auto","original","light","dark"].includes(v.logoTreatment))return false;
 if(v?.priceStyle!==undefined&&!validPriceStyle(v.priceStyle))return false;
 if(v?.backgroundMode!==undefined&&!['gradient','solid','transparent'].includes(v.backgroundMode))return false;
 if(v?.order!==undefined&&(!Array.isArray(v.order)||v.order.length!==layerKeys.length||!layerKeys.every(key=>v.order?.includes(key))))return false;
 if(v?.layerOptions!==undefined){
  if(!v.layerOptions||typeof v.layerOptions!=="object"||Array.isArray(v.layerOptions))return false;
  for(const [key,o] of Object.entries(v.layerOptions)){
   if(!layerKeys.includes(key as LayerKey)||!o||typeof o!=="object"||Array.isArray(o))return false;
   if([o.hidden,o.locked,o.aspectLocked].some(value=>value!==undefined&&typeof value!=="boolean"))return false;
   if(o.rotation!==undefined&&(!Number.isFinite(o.rotation)||Math.abs(o.rotation)>180))return false;
   if(o.opacity!==undefined&&(!Number.isFinite(o.opacity)||o.opacity<0||o.opacity>1))return false;
   if(o.imageFit!==undefined&&o.imageFit!=="fit"&&o.imageFit!=="fill")return false;
  }
 }
 return !!v&&typeof v==="object"&&layerKeys.every(k=>{const z=v.layers?.[k];return !!z&&[z.x,z.y,z.w,z.h].every(n=>typeof n==="number"&&Number.isFinite(n))&&z.w>=.05&&z.h>=.025&&z.x>=0&&z.y>=0&&z.x+z.w<=1.000001&&z.y+z.h<=1.000001;})&&fonts.includes(v.font)&&["flat","shadow","outline"].includes(v.effect)&&[v.ink,v.accent,v.background,v.wordartColor].every(c=>typeof c==="string"&&/^#[0-9a-f]{6}$/i.test(c))&&[v.headline,v.subtitle,v.wordart].every(t=>typeof t==="string"&&t.length<=180)&&[v.wordartX,v.wordartY].every(n=>typeof n==="number"&&n>=0&&n<=.8);
}
type EditorProps={source:TextSource;changeFooter:(key:FooterKey,value:string)=>void;design:Design;change:(d:Design)=>void;preview:string;ratio:number;photoRatio:number;zoom:number;setZoom:(zoom:number)=>void;focus:boolean;openPanel:(name:"Text & WordArt"|"Product Photos"|"Background & Decorations")=>void};
export default function Editor({source,changeFooter,design,change,preview,ratio,photoRatio,zoom,setZoom,focus,openPanel}:EditorProps){
 const [inspector,setInspector]=useState(true),[tab,setTab]=useState<"layers"|"properties">("layers");
 const [textTarget,setTextTarget]=useState<HTMLElement|null>(null),[backgroundTarget,setBackgroundTarget]=useState<HTMLElement|null>(null);
 const stage=useRef<HTMLDivElement>(null);
 const draggedLayer=useRef<LayerKey|null>(null);
 useEffect(()=>{
  setTextTarget(document.getElementById("mp-text-controls"));
  setBackgroundTarget(document.getElementById("mp-background-controls"));
  if(window.matchMedia("(max-width: 850px)").matches)setInspector(false);
 },[]);
 const [key,setKey]=useState<LayerKey>("photo"),[undo,setUndo]=useState<Design[]>([]),[redo,setRedo]=useState<Design[]>([]);
 const [selectedCopy,setSelectedCopy]=useState("");
 const [selectedWordart,setSelectedWordart]=useState("");
 const wordartDrag=useRef<{id:string;x:number;y:number;before:Design;rect:LayerRect;resize:boolean}|null>(null);
 const [multiSelect,setMultiSelect]=useState(false),[selection,setSelection]=useState<LayerKey[]>([]);
 const board=useRef<HTMLDivElement>(null),drag=useRef<{key:LayerKey;x:number;y:number;rect:LayerRect;before:Design;resize:boolean;members:LayerKey[]}|null>(null);
 const update=(next:Design)=>{setUndo(h=>[...h.slice(-29),structuredClone(design)]);setRedo([]);change(next);};
 const patch=(p:Partial<Design>)=>update({...design,...p});
 const priceStyle=priceStyleOf(design);
 const patchPrice=(p:Partial<PriceStyle>)=>patch({priceStyle:{...priceStyle,...p}});
 const order=design.order??layerKeys;
 const copies=design.copies??[];
 const activeCopy=copies.find(copy=>copy.id===selectedCopy);
 const artworks=wordartsOf(design),activeWordart=artworks.find(a=>a.id===selectedWordart);
 const saveWordarts=(next:WordArt[])=>patch({textEditing:{...design.textEditing,wordarts:next},wordart:""});
 const editWordart=(id:string,p:Partial<WordArt>)=>saveWordarts(artworks.map(a=>a.id===id?{...a,...p}:a));
 const selectWordart=(id:string)=>{setSelectedWordart(id);setSelectedCopy("");setMultiSelect(false);setSelection([]);setInspector(true);setTab("properties");};
 const addWordart=(value="YOUR TEXT")=>{if(artworks.length>=wordartLimit)return;const a=newWordart(value,artworks.length);saveWordarts([...artworks,a]);selectWordart(a.id);};
 const duplicateWordart=(a:WordArt)=>{if(artworks.length>=wordartLimit)return;const b={...structuredClone(a),id:"wordart-"+crypto.randomUUID(),rect:clampLayer({...a.rect,x:a.rect.x+.02,y:a.rect.y+.02}),locked:false};saveWordarts([...artworks,b]);selectWordart(b.id);};
 const removeWordart=(id:string)=>{saveWordarts(artworks.filter(a=>a.id!==id));setSelectedWordart("");};
 const arrangeWordart=(a:WordArt,front:boolean)=>{const list=artworks.filter(item=>item.id!==a.id);if(front)list.push(a);else list.unshift(a);saveWordarts(list);};
 const moveWordart=(e:PointerEvent<HTMLButtonElement>,a:WordArt,resize=false)=>{e.preventDefault();selectWordart(a.id);if(a.locked)return;e.currentTarget.setPointerCapture(e.pointerId);wordartDrag.current={id:a.id,x:e.clientX,y:e.clientY,before:structuredClone(design),rect:{...a.rect},resize};};
 const onWordartMove=(e:PointerEvent<HTMLButtonElement>)=>{const d=wordartDrag.current,b=board.current?.getBoundingClientRect();if(!d||!b)return;const dx=(e.clientX-d.x)/b.width,dy=(e.clientY-d.y)/b.height;const rect=d.resize?resizeLayer(d.rect,d.rect.w+dx,d.rect.h+dy,false,"width"):clampLayer({...d.rect,x:d.rect.x+dx,y:d.rect.y+dy});change({...d.before,wordart:"",textEditing:{...d.before.textEditing,wordarts:wordartsOf(d.before).map(a=>a.id===d.id?{...a,rect}:a)}});};
 const endWordart=()=>{const d=wordartDrag.current;if(d){setUndo(h=>[...h.slice(-29),d.before]);setRedo([]);wordartDrag.current=null;}};
 const keyboardWordart=(e:KeyboardEvent<HTMLButtonElement>,a:WordArt)=>{if(e.key==="Enter"){e.preventDefault();selectWordart(a.id);return;}if(a.locked)return;if(e.key==="Delete"||e.key==="Backspace"){e.preventDefault();removeWordart(a.id);return;}const directions:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};const v=directions[e.key];if(!v)return;e.preventDefault();const step=e.shiftKey?.05:.01;editWordart(a.id,{rect:clampLayer({...a.rect,x:a.rect.x+step*v[0],y:a.rect.y+step*v[1]})});};
 const wordartProperties=activeWordart?<WordartProperties art={activeWordart} change={p=>editWordart(activeWordart.id,p)} remove={()=>removeWordart(activeWordart.id)} duplicate={()=>duplicateWordart(activeWordart)} canDuplicate={artworks.length<wordartLimit} front={()=>arrangeWordart(activeWordart,true)} back={()=>arrangeWordart(activeWordart,false)}/>:null;
 const copySource=activeCopy?.source??key;
 const groups=design.groups??[];
 const membersOf=(layer:LayerKey)=>groups.find(group=>group.includes(layer))??[layer];
 const selectedMembers=activeCopy||activeWordart?[]:multiSelect?selection:membersOf(key);
 const translate=(layers:Design["layers"],members:LayerKey[],dx:number,dy:number)=>{
  const bounds=members.map(layer=>layers[layer]);
  const x=Math.max(-Math.min(...bounds.map(r=>r.x)),Math.min(1-Math.max(...bounds.map(r=>r.x+r.w)),dx));
  const y=Math.max(-Math.min(...bounds.map(r=>r.y)),Math.min(1-Math.max(...bounds.map(r=>r.y+r.h)),dy));
  if(!x&&!y)return layers;
  const next={...layers};
  for(const layer of members){const rect=layers[layer];next[layer]={...rect,x:rect.x+x,y:rect.y+y};}
  return next;
 };
 const option=(layer:LayerKey)=>design.layerOptions?.[layer]??{};
 const editOption=(layer:LayerKey,values:LayerOptions)=>patch({layerOptions:{...design.layerOptions,[layer]:{...option(layer),...values}}});
 const arrange=(layer:LayerKey,to:number)=>{
  const at=order.indexOf(layer);
  if(at===to)return;
  const next=[...order];
  next.splice(at,1);
  next.splice(to,0,layer);
  patch({order:next});
 };
 const move=(e:PointerEvent<HTMLButtonElement>,k:LayerKey,resize=false)=>{
  e.preventDefault();
  setSelectedWordart("");setSelectedCopy("");
  setKey(k);
  const members=resize?[k]:membersOf(k);
  if(members.some(layer=>option(layer).locked))return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag.current={key:k,x:e.clientX,y:e.clientY,rect:{...design.layers[k]},before:structuredClone(design),resize,members};
 };
 const onMove=(e:PointerEvent<HTMLButtonElement>)=>{
  const d=drag.current,b=board.current?.getBoundingClientRect();
  if(!d||!b)return;
  const dx=(e.clientX-d.x)/b.width,dy=(e.clientY-d.y)/b.height;
  if(!d.resize){change({...design,layers:translate(d.before.layers,d.members,dx,dy)});return;}
  const axis=Math.abs(dx/d.rect.w)>=Math.abs(dy/d.rect.h)?"width":"height";
  const next=resizeLayer(d.rect,d.rect.w+dx,d.rect.h+dy,option(d.key).aspectLocked,axis);
  change({...design,layers:{...design.layers,[d.key]:next}});
 };
 const changeGeometry=(axis:keyof LayerRect,value:number)=>{
  const rect=design.layers[key];
  const next=axis==="w"||axis==="h"?resizeLayer(rect,axis==="w"?value:rect.w,axis==="h"?value:rect.h,option(key).aspectLocked,axis==="w"?"width":"height"):clampLayer({...rect,[axis]:value});
  update({...design,layers:{...design.layers,[key]:next}});
 };
 const end=()=>{if(drag.current){const b=drag.current.before;setUndo(h=>[...h.slice(-29),b]);setRedo([]);drag.current=null;}};
 const undoEdit=()=>{setRedo(h=>[...h,structuredClone(design)]);change(undo[undo.length-1]);setUndo(h=>h.slice(0,-1));};
 const redoEdit=()=>{setUndo(h=>[...h,structuredClone(design)]);change(redo[redo.length-1]);setRedo(h=>h.slice(0,-1));};
 const select=(layer:LayerKey)=>{
  setSelectedWordart("");setSelectedCopy("");
  setKey(layer);
  if(multiSelect)setSelection(current=>current.includes(layer)?current.filter(item=>item!==layer):[...current,layer]);
 };
 const groupSelection=()=>{
  const merged=[...new Set(selection.flatMap(membersOf))];
  if(merged.length<2)return;
  patch({groups:[...groups.filter(group=>!group.some(layer=>merged.includes(layer))),merged]});
  setKey(merged[0]);setMultiSelect(false);setSelection([]);
 };
 const duplicateLayer=()=>{
  if(copies.length>=copyLimit||!copyableLayers.includes(copySource as CopySource))return;
  const rect=activeCopy?.rect??design.layers[copySource];
  const copy={id:"copy-"+crypto.randomUUID(),source:copySource as CopySource,rect:clampLayer({...rect,x:rect.x+.02,y:rect.y+.02})};
  patch({copies:[...copies,copy]});setSelectedCopy(copy.id);setTab("properties");
 };
 const changeCopyGeometry=(copy:LayerCopy,axis:keyof LayerRect,value:number)=>{
  const rect=clampLayer({...copy.rect,[axis]:value});
  patch({copies:copies.map(item=>item.id===copy.id?{...item,rect}:item)});
 };
 const smartLayout=smartProductLayout(design.layers,ratio,photoRatio);
 const canSmartArrange=!!smartLayout&&!["photo","details"].some(k=>option(k as LayerKey).locked||option(k as LayerKey).hidden||membersOf(k as LayerKey).length>1)&&!copies.some(c=>c.source==="photo"||c.source==="details");
 const arrangeProduct=()=>{if(!canSmartArrange||!smartLayout)return;update({...design,layers:smartLayout,layerOptions:{...design.layerOptions,photo:{...option("photo"),rotation:0},details:{...option("details"),rotation:0}}});};
 const selectedIndex=order.indexOf(key);
 const align=(alignment:string)=>{
  const rect=design.layers[key];
  switch(alignment){
   case "left": changeGeometry("x",0); break;
   case "center": changeGeometry("x",(1-rect.w)/2); break;
   case "right": changeGeometry("x",1-rect.w); break;
   case "top": changeGeometry("y",0); break;
   case "middle": changeGeometry("y",(1-rect.h)/2); break;
   case "bottom": changeGeometry("y",1-rect.h); break;
  }
 };
 const editWithKeyboard=(event:KeyboardEvent<HTMLButtonElement>,layer:LayerKey)=>{
  if((event.ctrlKey||event.metaKey)&&!event.altKey){
   const shortcut=event.key.toLowerCase();
   if(shortcut==="z"||shortcut==="y"){
    event.preventDefault();
    if(shortcut==="y"||event.shiftKey){if(redo.length)redoEdit();}
    else if(undo.length)undoEdit();
   }
   return;
  }
  const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as const;
  const direction=directions[event.key as keyof typeof directions];
  const members=membersOf(layer);
  if(!direction||members.some(member=>option(member).locked)||option(layer).hidden||event.altKey)return;
  event.preventDefault();
  const step=event.shiftKey?.05:.01;
  const next=translate(design.layers,members,direction[0]*step,direction[1]*step);
  if(next===design.layers)return;
  setKey(layer);
  update({...design,layers:next});
 };
 return <section className={"mp-editor"+(inspector&&!focus?"":" mp-inspector-closed")} aria-label="Canvas editor">
 <div className="mp-canvas-toolbar" role="toolbar" aria-label="Canvas tools">
  <button type="button" onClick={()=>setTab("layers")}>Select</button>
  <button type="button" onClick={()=>openPanel("Text & WordArt")}>Text</button>
  <button type="button" onClick={()=>openPanel("Text & WordArt")}>WordArt</button>
  <button type="button" onClick={()=>openPanel("Product Photos")}>Image</button>
  <button type="button" onClick={()=>openPanel("Background & Decorations")}>Background</button>
  <button type="button" disabled={!canSmartArrange} title="Arrange photo and description in separate regions; unlock or ungroup them first. Undo restores your layout." onClick={arrangeProduct}>Smart Arrange</button>
  <button type="button" disabled={!undo.length} onClick={undoEdit}>Undo</button>
  <button type="button" disabled={!redo.length} onClick={redoEdit}>Redo</button>
  <button type="button" aria-label="Zoom out" onClick={()=>setZoom(Math.max(40,zoom-10))}>−</button>
  <button type="button" aria-label="Zoom in" onClick={()=>setZoom(Math.min(160,zoom+10))}>+</button>
  <button type="button" onClick={()=>{if(document.fullscreenElement)void document.exitFullscreen().catch(()=>{});else void stage.current?.requestFullscreen?.().catch(()=>{});}}>Fullscreen</button>
  {!focus&&<button type="button" aria-expanded={inspector} onClick={()=>setInspector(!inspector)}>{inspector?"Hide inspector":"Show inspector"}</button>}
 </div>
 <div className="mp-stage" ref={stage}><div className="mp-board-slot">
 <div ref={board} className={"mp-board"+(design.backgroundMode==="transparent"?" mp-alpha":"")} style={{aspectRatio:ratio,backgroundColor:design.backgroundMode==="transparent"?undefined:design.background,width:"min("+zoom+"%, "+(zoom*7.2)+"px, max(220px, calc((100dvh - 255px) * "+(ratio*zoom/100)+")))"}}>
 {preview&&<img src={preview} alt="Last generated artwork" draggable={false}/>}
 {order.filter(k=>!option(k).hidden).map(k=>{const v=design.layers[k];return <button key={k} type="button" className={"mp-layer "+(selectedMembers.includes(k)?"selected":"")} style={{left:v.x*100+"%",top:v.y*100+"%",width:v.w*100+"%",height:v.h*100+"%",transform:"rotate("+(option(k).rotation??0)+"deg)"}} onPointerDown={e=>move(e,k)} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end} onFocus={()=>{setSelectedWordart("");setSelectedCopy("");setKey(k);}} onDoubleClick={()=>{select(k);setTab("properties");setInspector(true);}} onKeyDown={e=>editWithKeyboard(e,k)} title={names[k]+": arrow keys move, Shift moves farther"}>{names[k]}</button>;})}
 {copies.map(copy=><button key={copy.id} type="button" className={"mp-layer "+(copy.id===activeCopy?.id?"selected":"")} style={{left:copy.rect.x*100+"%",top:copy.rect.y*100+"%",width:copy.rect.w*100+"%",height:copy.rect.h*100+"%"}} title={names[copy.source]+" copy"} onClick={()=>{setSelectedWordart("");setSelectedCopy(copy.id);setTab("properties");}}>{names[copy.source]} copy</button>)}
 {artworks.filter(a=>!a.hidden).map(a=><button key={a.id} type="button" aria-label={"WordArt: "+a.value} className={"mp-layer "+(activeWordart?.id===a.id?"selected":"")} style={{left:a.rect.x*100+"%",top:a.rect.y*100+"%",width:a.rect.w*100+"%",height:a.rect.h*100+"%",transform:"rotate("+a.rotation+"deg)"}} onPointerDown={e=>moveWordart(e,a)} onPointerMove={onWordartMove} onPointerUp={endWordart} onPointerCancel={endWordart} onDoubleClick={()=>selectWordart(a.id)} onKeyDown={e=>keyboardWordart(e,a)} onFocus={()=>selectWordart(a.id)} title={"Edit WordArt: "+a.value}>{a.value}</button>)}
 {activeWordart&&!activeWordart.locked&&!activeWordart.hidden&&<button type="button" className="mp-resize" aria-label="Resize WordArt" style={{left:(activeWordart.rect.x+activeWordart.rect.w)*100+"%",top:(activeWordart.rect.y+activeWordart.rect.h)*100+"%"}} onPointerDown={e=>moveWordart(e,activeWordart,true)} onPointerMove={onWordartMove} onPointerUp={endWordart} onPointerCancel={endWordart}/>}
 {!activeCopy&&!activeWordart&&!option(key).locked&&!option(key).hidden&&<button type="button" className="mp-resize" aria-label="Resize selected layer" style={{left:(design.layers[key].x+design.layers[key].w)*100+"%",top:(design.layers[key].y+design.layers[key].h)*100+"%"}} onPointerDown={e=>move(e,key,true)} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}/>}
 </div></div></div>
 {inspector&&!focus&&<aside className="mp-inspector" aria-label="Layer inspector">
  <div className="mp-inspector-tabs"><button type="button" aria-pressed={tab==="layers"} onClick={()=>setTab("layers")}>Layers</button><button type="button" aria-pressed={tab==="properties"} onClick={()=>setTab("properties")}>Properties</button></div>
  {tab==="layers"?<div className="mp-layer-list">{[...artworks].reverse().map(a=><div className="mp-layer-row" key={a.id}><button type="button" aria-pressed={activeWordart?.id===a.id} onClick={()=>selectWordart(a.id)}>T {a.value||"WordArt"}</button><button type="button" aria-label={(a.hidden?"Show ":"Hide ")+"WordArt "+a.value} onClick={()=>editWordart(a.id,{hidden:!a.hidden})}>{a.hidden?"○":"◉"}</button><button type="button" aria-label={(a.locked?"Unlock ":"Lock ")+"WordArt "+a.value} onClick={()=>editWordart(a.id,{locked:!a.locked})}>{a.locked?"▣":"□"}</button><button type="button" aria-label={"Delete WordArt "+a.value} onClick={()=>removeWordart(a.id)}>×</button></div>)}{[...copies].reverse().map((copy,index)=><button key={copy.id} type="button" aria-pressed={activeCopy?.id===copy.id} onClick={()=>{setSelectedWordart("");setSelectedCopy(copy.id);}}>{names[copy.source]} copy {copies.length-index}</button>)}{[...order].reverse().map(k=><div className="mp-layer-row" key={k} onDragOver={e=>{if(draggedLayer.current)e.preventDefault();}} onDrop={e=>{e.preventDefault();const source=draggedLayer.current;draggedLayer.current=null;if(source)arrange(source,order.indexOf(k));}}>
   <button type="button" aria-pressed={selectedMembers.includes(k)} onClick={()=>select(k)} onKeyDown={e=>editWithKeyboard(e,k)}><span aria-hidden="true">{k==="photo"||k==="logo"?"▣":"T"}</span>{names[k]}</button>
   <button type="button" aria-label={(option(k).hidden?"Show ":"Hide ")+names[k]} onClick={()=>editOption(k,{hidden:!option(k).hidden})}>{option(k).hidden?"○":"◉"}</button>
   <button type="button" aria-label={(option(k).locked?"Unlock ":"Lock ")+names[k]} onClick={()=>editOption(k,{locked:!option(k).locked})}>{option(k).locked?"▣":"□"}</button>
   <button type="button" draggable aria-label={"Drag "+names[k]+" to reorder"} onDragStart={e=>{draggedLayer.current=k;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",k);}} onDragEnd={()=>{draggedLayer.current=null;}}>⋮</button>
  </div>)}
  <div className="mp-row">
   <button type="button" disabled={multiSelect||copies.length>=copyLimit||!copyableLayers.includes(copySource as CopySource)} onClick={duplicateLayer}>Duplicate layer</button>
   <button type="button" disabled={!!activeCopy} aria-pressed={multiSelect} onClick={()=>{setMultiSelect(!multiSelect);setSelection(multiSelect?[]:[key]);}}>Multi-select</button>
   {multiSelect&&<button type="button" disabled={selection.length<2} onClick={groupSelection}>Group selected</button>}
   {!multiSelect&&membersOf(key).length>1&&<button type="button" onClick={()=>patch({groups:groups.filter(group=>!group.includes(key))})}>Ungroup</button>}
  </div>
  <div className="mp-row">
   <button type="button" disabled={!!activeCopy||selectedIndex===order.length-1} onClick={()=>arrange(key,selectedIndex+1)}>Forward</button>
   <button type="button" disabled={selectedIndex===0} onClick={()=>arrange(key,selectedIndex-1)}>Backward</button>
   <button type="button" disabled={selectedIndex===order.length-1} onClick={()=>arrange(key,order.length-1)}>Bring to front</button>
   <button type="button" disabled={selectedIndex===0} onClick={()=>arrange(key,0)}>Send to back</button>
  </div></div>:activeWordart?wordartProperties:activeCopy?<div className="mp-controls">
   <h3>{names[activeCopy.source]} copy</h3>
   <div className="mp-grid">{(["x","y","w","h"] as const).map(axis=><label key={axis}>{({x:"Left",y:"Top",w:"Width",h:"Height"})[axis]} (%)<input type="number" min={0} max={100} step={1} value={Math.round(activeCopy.rect[axis]*100)} onChange={e=>changeCopyGeometry(activeCopy,axis,Number(e.target.value)/100)}/></label>)}</div>
   <button type="button" onClick={()=>{patch({copies:copies.filter(copy=>copy.id!==activeCopy.id)});setSelectedCopy("");}}>Delete copy</button>
  </div>:<div className="mp-controls">
  <h3>{names[key]}</h3>
 {["headline","subtitle","details","period","price","footer"].includes(key)&&<fieldset className="mp-controls" disabled={option(key).locked}><TextProperties layer={key} design={design} source={source} change={update} changeFooter={changeFooter}/></fieldset>}
 <div className="mp-grid">{(["x","y","w","h"] as const).map(a=><label key={a}>{({x:"Left",y:"Top",w:"Width",h:"Height"})[a]} (%)<input type="number" min={0} max={100} step={1} disabled={option(key).locked} value={Math.round(design.layers[key][a]*100)} onChange={e=>changeGeometry(a,Number(e.target.value)/100)}/></label>)}</div>
 <label>Align to canvas <select value="" disabled={option(key).locked} onChange={e=>align(e.target.value)}><option value="" disabled>Choose alignment</option><option value="left">Left</option><option value="center">Center horizontally</option><option value="right">Right</option><option value="top">Top</option><option value="middle">Center vertically</option><option value="bottom">Bottom</option></select></label>
 <label><input type="checkbox" checked={option(key).aspectLocked??false} disabled={option(key).locked} onChange={e=>editOption(key,{aspectLocked:e.target.checked})}/> Lock aspect ratio</label>
 {key==="photo"&&<label>Photo framing <select disabled={option(key).locked} value={option(key).imageFit??"fit"} onChange={e=>editOption(key,{imageFit:e.target.value as "fit"|"fill"})}><option value="fit">Fit entire photo</option><option value="fill">Fill and crop</option></select></label>}
 {key==="photo"&&<label>Product background mode <select aria-label="Product background mode" disabled={option(key).locked} value={design.photoBackdrop??"blend"} onChange={e=>patch({photoBackdrop:e.target.value as PhotoBackdrop})}><option value="cutout">Transparent cutout</option><option value="blend">Blend with template</option><option value="matched">Template-matched fill</option><option value="spotlight">Soft spotlight / stage</option></select></label>}
 {key==="details"&&<label>Brand logo treatment <select aria-label="Brand logo treatment" disabled={option(key).locked} value={design.logoTreatment??"auto"} onChange={e=>patch({logoTreatment:e.target.value as LogoTreatment})}><option value="auto">Automatic contrast</option><option value="original">Original logo</option><option value="light">Light logo panel</option><option value="dark">Dark logo panel</option></select></label>}
 {key==="price"&&<fieldset className="mp-controls" disabled={option(key).locked}>
  <legend>Price Appearance</legend>
  {(["srp","promo"] as const).map(part=>{
   const title=part==="srp"?"SRP":"Promo price",mode=part==="srp"?"srpMode":"promoMode",bg=part==="srp"?"srpBackground":"promoBackground",gradient=part==="srp"?"srpGradient":"promoGradient",ink=part==="srp"?"srpText":"promoText",size=part==="srp"?"srpSize":"promoSize";
   return <div key={part} className="mp-controls">
    <strong>{title}</strong>
    <label>{title} background type <select value={priceStyle[mode]} onChange={e=>patchPrice({[mode]:e.target.value as BackgroundMode})}><option value="solid">Solid</option><option value="gradient">Gradient</option><option value="transparent">Transparent</option></select></label>
    {priceStyle[mode]!=="transparent"&&<label>{title} background <input type="color" value={priceStyle[bg]} onChange={e=>patchPrice({[bg]:e.target.value})}/></label>}
    {priceStyle[mode]==="gradient"&&<label>{title} gradient end <input type="color" value={priceStyle[gradient]} onChange={e=>patchPrice({[gradient]:e.target.value})}/></label>}
    <label>{title} text color <input type="color" disabled={priceStyle.autoContrast} value={priceStyle[ink]} onChange={e=>patchPrice({[ink]:e.target.value})}/></label>
    <label>{title} font size (%) <input type="number" min={50} max={150} value={priceStyle[size]} onChange={e=>patchPrice({[size]:Math.max(50,Math.min(150,+e.target.value))})}/></label>
   </div>;
  })}
  <label><input type="checkbox" checked={priceStyle.autoContrast} onChange={e=>patchPrice({autoContrast:e.target.checked})}/> Automatic text contrast</label>
  <label>Price border color <input type="color" value={priceStyle.borderColor} onChange={e=>patchPrice({borderColor:e.target.value})}/></label>
  <label>Price border thickness <input type="range" min={0} max={12} value={priceStyle.borderWidth} onChange={e=>patchPrice({borderWidth:+e.target.value})}/></label>
  <label>Price corner roundness (%) <input type="range" min={0} max={100} value={priceStyle.radius} onChange={e=>patchPrice({radius:+e.target.value})}/></label>
  <button type="button" onClick={()=>patch({priceStyle:undefined})}>Reset price appearance</button>
 </fieldset>}
 <label>Rotation (°) <input type="number" min={-180} max={180} disabled={option(key).locked} value={option(key).rotation??0} onChange={e=>editOption(key,{rotation:Math.max(-180,Math.min(180,+e.target.value))})}/></label>
 <label>Opacity (%) <input type="range" min={0} max={100} disabled={option(key).locked} value={(option(key).opacity??1)*100} onChange={e=>editOption(key,{opacity:+e.target.value/100})}/></label>
 <button type="button" onClick={()=>update(structuredClone(initialDesign))}>Reset design</button></div>}</aside>}
 {textTarget&&createPortal(<div className="mp-text-controls">
 <label>Campaign headline <textarea value={design.headline} maxLength={180} onChange={e=>patch({headline:e.target.value})}/></label>
 <label>Subtitle <input value={design.subtitle} maxLength={180} onChange={e=>patch({subtitle:e.target.value})}/></label>
 <label>Font family <select value={design.font} onChange={e=>patch({font:e.target.value})}>{fonts.map(f=><option key={f} style={{fontFamily:f}}>{f}</option>)}</select></label>
 <p style={{fontFamily:design.font,fontWeight:900}}>MegaPost Studio</p>
 <div className="mp-grid">{(["ink","accent","wordartColor"] as const).map(k=><label key={k}>{({ink:"Text",accent:"Template price panel",wordartColor:"WordArt"})[k]}<input type="color" value={design[k]} onChange={e=>patch({[k]:e.target.value})}/></label>)}</div>
 <label>Headline effect <select value={design.effect} onChange={e=>patch({effect:e.target.value as Design["effect"]})}><option value="flat">Flat</option><option value="shadow">Shadow</option><option value="outline">Outline</option></select></label>
 <h3>WordArt</h3>
 <button type="button" disabled={artworks.length>=wordartLimit} onClick={()=>addWordart()}>+ Add WordArt</button>
 <label>Ready-made WordArt <select value="" disabled={artworks.length>=wordartLimit} onChange={e=>{if(e.target.value)addWordart(e.target.value);}}>{[...wordarts,"CARAVAN SPECIAL!","KOTEN SPECIAL!","FREEBIES","LIMITED OFFER","SAVE BIG"].map(w=><option key={w} value={w}>{w||"Choose a preset"}</option>)}</select></label>
 <p>Select a text layer or WordArt on the canvas or in Layers, then edit its content and appearance in Properties. {artworks.length}/{wordartLimit} WordArt layers.</p>
 {(!inspector||focus)&&wordartProperties}
 </div>,textTarget)}
 {backgroundTarget&&createPortal(<div className="mp-text-controls"><label>Background type <select value={design.backgroundMode??"gradient"} onChange={e=>patch({backgroundMode:e.target.value as BackgroundMode})}><option value="gradient">Gradient</option><option value="solid">Solid color</option><option value="transparent">Transparent</option></select></label>{design.backgroundMode!=="transparent"&&<label>Background color <input type="color" value={design.background} onChange={e=>patch({background:e.target.value})}/></label>}</div>,backgroundTarget)}
 </section>;
}
