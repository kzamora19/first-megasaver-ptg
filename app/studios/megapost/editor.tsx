"use client";
import {useRef,useState,type PointerEvent} from "react";
import {clampLayer,layerKeys,layerDefaults,type LayerRect,type LayerKey} from "@/lib/ptg/megapost-editor.mjs";
export type Design={layers:Record<LayerKey,LayerRect>;headline:string;subtitle:string;font:string;ink:string;accent:string;background:string;effect:"flat"|"shadow"|"outline";wordart:string;wordartColor:string;wordartX:number;wordartY:number};
export const initialDesign:Design={layers:structuredClone(layerDefaults),headline:"PAYDAY\nSULIT BUYS",subtitle:"Gawin nating sulit ang Payday mo!",font:"Arial Black",ink:"#ffffff",accent:"#ed101b",background:"#06378e",effect:"shadow",wordart:"",wordartColor:"#ffe447",wordartX:.65,wordartY:.48};
export const fonts=["Arial Black","Arial","Impact","Georgia","Trebuchet MS","Verdana","Tahoma","Times New Roman","Courier New","Segoe UI","sans-serif","serif","cursive"];
export const wordarts=["","PAYDAY SULIT BUYS","MEGA SALE","SUPER SAVINGS","BIGGER & BRIGHTER HOLIDAYS","CHRISTMAS SPECIALS","NEW ARRIVAL","PRICE DROP","GRAB IT NOW","LAST DAY SALE"];
const names:Record<LayerKey,string>={logo:"Logo",headline:"Campaign title",subtitle:"Subtitle",period:"Promo period",photo:"Product photo",details:"Product details",price:"Price box",footer:"Footer / terms"};
export function validDesign(d:unknown):d is Design{
 const v=d as Design;
 return !!v&&typeof v==="object"&&layerKeys.every(k=>{const z=v.layers?.[k];return !!z&&[z.x,z.y,z.w,z.h].every(n=>typeof n==="number"&&Number.isFinite(n))&&z.w>=.05&&z.h>=.025&&z.x>=0&&z.y>=0&&z.x+z.w<=1.000001&&z.y+z.h<=1.000001;})&&fonts.includes(v.font)&&["flat","shadow","outline"].includes(v.effect)&&[v.ink,v.accent,v.background,v.wordartColor].every(c=>typeof c==="string"&&/^#[0-9a-f]{6}$/i.test(c))&&[v.headline,v.subtitle,v.wordart].every(t=>typeof t==="string"&&t.length<=180)&&[v.wordartX,v.wordartY].every(n=>typeof n==="number"&&n>=0&&n<=.8);
}
export default function Editor({design,change,preview,ratio}:{design:Design;change:(d:Design)=>void;preview:string;ratio:number}){
 const [key,setKey]=useState<LayerKey>("photo"),[undo,setUndo]=useState<Design[]>([]),[redo,setRedo]=useState<Design[]>([]);
 const board=useRef<HTMLDivElement>(null),drag=useRef<{key:LayerKey;x:number;y:number;rect:LayerRect;before:Design}|null>(null);
 const update=(next:Design)=>{setUndo(h=>[...h.slice(-29),structuredClone(design)]);setRedo([]);change(next);};
 const patch=(p:Partial<Design>)=>update({...design,...p});
 const move=(e:PointerEvent<HTMLButtonElement>,k:LayerKey)=>{e.preventDefault();setKey(k);e.currentTarget.setPointerCapture(e.pointerId);drag.current={key:k,x:e.clientX,y:e.clientY,rect:{...design.layers[k]},before:structuredClone(design)};};
 const onMove=(e:PointerEvent<HTMLButtonElement>)=>{const d=drag.current,b=board.current?.getBoundingClientRect();if(!d||!b)return;change({...design,layers:{...design.layers,[d.key]:clampLayer({...d.rect,x:d.rect.x+(e.clientX-d.x)/b.width,y:d.rect.y+(e.clientY-d.y)/b.height})}});};
 const end=()=>{if(drag.current){const b=drag.current.before;setUndo(h=>[...h.slice(-29),b]);setRedo([]);drag.current=null;}};
 return <section className="mp-editor"><h2>Design editor</h2><p>Drag a layer to move it; use numeric controls for size and position. Generate preview to refresh the finished artwork.</p>
 <div ref={board} className="mp-board" style={{aspectRatio:ratio,background:design.background}}>
 {preview&&<img src={preview} alt="Last generated artwork" draggable={false}/>}
 {layerKeys.map(k=>{const v=design.layers[k];return <button key={k} type="button" className={"mp-layer "+(key===k?"selected":"")} style={{left:v.x*100+"%",top:v.y*100+"%",width:v.w*100+"%",height:v.h*100+"%"}} onPointerDown={e=>move(e,k)} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end} onFocus={()=>setKey(k)}>{names[k]}</button>;})}
 </div><div className="mp-row"><button type="button" disabled={!undo.length} onClick={()=>{setRedo(h=>[...h,structuredClone(design)]);change(undo[undo.length-1]);setUndo(h=>h.slice(0,-1));}}>Undo</button><button type="button" disabled={!redo.length} onClick={()=>{setUndo(h=>[...h,structuredClone(design)]);change(redo[redo.length-1]);setRedo(h=>h.slice(0,-1));}}>Redo</button><button type="button" onClick={()=>update(structuredClone(initialDesign))}>Reset design</button></div>
 <label>Layer <select value={key} onChange={e=>setKey(e.target.value as LayerKey)}>{layerKeys.map(k=><option key={k} value={k}>{names[k]}</option>)}</select></label>
 <div className="mp-grid">{(["x","y","w","h"] as const).map(a=><label key={a}>{({x:"Left",y:"Top",w:"Width",h:"Height"})[a]} (%)<input type="number" min={0} max={100} step={1} value={Math.round(design.layers[key][a]*100)} onChange={e=>update({...design,layers:{...design.layers,[key]:clampLayer({...design.layers[key],[a]:Number(e.target.value)/100})}})}/></label>)}</div>
 <label>Campaign headline <textarea value={design.headline} maxLength={180} onChange={e=>patch({headline:e.target.value})}/></label>
 <label>Subtitle <input value={design.subtitle} maxLength={180} onChange={e=>patch({subtitle:e.target.value})}/></label>
 <label>Font family <select value={design.font} onChange={e=>patch({font:e.target.value})}>{fonts.map(f=><option key={f} style={{fontFamily:f}}>{f}</option>)}</select></label>
 <p style={{fontFamily:design.font,fontWeight:900,fontSize:24}}>MegaPost · ₱24,495</p>
 <div className="mp-grid">{(["ink","accent","background","wordartColor"] as const).map(k=><label key={k}>{({ink:"Text",accent:"Price panel",background:"Background",wordartColor:"WordArt"})[k]}<input type="color" value={design[k]} onChange={e=>patch({[k]:e.target.value})}/></label>)}</div>
 <label>Headline effect <select value={design.effect} onChange={e=>patch({effect:e.target.value as Design["effect"]})}><option value="flat">Flat</option><option value="shadow">Shadow</option><option value="outline">Outline</option></select></label>
 <label>Ready-made WordArt <select value={wordarts.includes(design.wordart)?design.wordart:""} onChange={e=>patch({wordart:e.target.value})}>{wordarts.map(w=><option key={w} value={w}>{w||"None"}</option>)}</select></label>
 <label>Custom WordArt <input maxLength={100} value={design.wordart} onChange={e=>patch({wordart:e.target.value})}/></label>
 <div className="mp-grid"><label>WordArt left (%) <input type="number" min={0} max={80} value={Math.round(design.wordartX*100)} onChange={e=>patch({wordartX:Math.min(.8,Math.max(0,+e.target.value/100))})}/></label><label>WordArt top (%) <input type="number" min={0} max={80} value={Math.round(design.wordartY*100)} onChange={e=>patch({wordartY:Math.min(.8,Math.max(0,+e.target.value/100))})}/></label></div>
 </section>;
}
