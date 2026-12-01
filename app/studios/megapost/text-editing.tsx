"use client";
import type {Design} from "./editor";
import {textFonts,FontOptions,FontSample,fontStack} from "./font-library";
import {clampLayer,type LayerRect} from "@/lib/ptg/megapost-editor.mjs";
export {textFonts} from "./font-library";
export const textSlots=["headline","subtitle","details","period","srp","promo","terms","branch"] as const;
export type TextSlot=(typeof textSlots)[number];
export type TextStyle={font?:string;size?:number;color?:string;secondary?:string;effect?:"flat"|"outline"|"shadow"|"3d"|"gradient";bold?:boolean;italic?:boolean;align?:"left"|"center"|"right"};
export type WordArt={id:string;value:string;rect:LayerRect;style:TextStyle;rotation:number;opacity:number;hidden:boolean;locked:boolean};
export type OfferFields={offerId:string;barcode:string;details?:string;period?:string;srp?:string;promo?:string};
export type TextEditing={wordarts?:WordArt[];styles?:Partial<Record<TextSlot,TextStyle>>;offer?:OfferFields};
export type TextSource={offerId:string;barcode:string;details:string;period:string;srp:string;promo:string;terms:string;freebie:string;branchName:string;contact:string};
export type FooterKey="terms"|"freebie"|"branchName"|"contact";
export const wordartLimit=20;
const color=(v:unknown)=>typeof v==="string"&&/^#[0-9a-f]{6}$/i.test(v);
function validStyle(s:TextStyle){return !!s&&typeof s==="object"&&!Array.isArray(s)&&(s.font===undefined||textFonts.includes(s.font))&&(s.size===undefined||(Number.isFinite(s.size)&&s.size>=8&&s.size<=300))&&[s.color,s.secondary].every(v=>v===undefined||color(v))&&(s.effect===undefined||["flat","outline","shadow","3d","gradient"].includes(s.effect))&&(s.align===undefined||["left","center","right"].includes(s.align))&&[s.bold,s.italic].every(v=>v===undefined||typeof v==="boolean");}
export function validTextEditing(e:TextEditing|undefined){
 if(e===undefined)return true;
 if(!e||typeof e!=="object"||Array.isArray(e))return false;
 if(e.styles!==undefined&&(!e.styles||typeof e.styles!=="object"||Array.isArray(e.styles)||Object.entries(e.styles).some(([k,v])=>!textSlots.includes(k as TextSlot)||!validStyle(v))))return false;
 if(e.offer!==undefined){const o=e.offer;if(!o||typeof o.offerId!=="string"||o.offerId.length>180||typeof o.barcode!=="string"||o.barcode.length>80||[o.details,o.period].some(v=>v!==undefined&&(typeof v!=="string"||v.length>300))||[o.srp,o.promo].some(v=>v!==undefined&&(typeof v!=="string"||v.length>20||!/^\d*(?:\.\d{0,2})?$/.test(v))))return false;}
 if(e.wordarts!==undefined){if(!Array.isArray(e.wordarts)||e.wordarts.length>wordartLimit)return false;const ids=new Set<string>();for(const a of e.wordarts){const r=a?.rect;if(!a||typeof a.id!=="string"||!/^(legacy-wordart|wordart-[a-f0-9-]{36})$/.test(a.id)||ids.has(a.id)||typeof a.value!=="string"||a.value.length>180||!validStyle(a.style)||!Number.isFinite(a.rotation)||Math.abs(a.rotation)>180||!Number.isFinite(a.opacity)||a.opacity<0||a.opacity>1||[a.locked,a.hidden].some(v=>typeof v!=="boolean")||!r||![r.x,r.y,r.w,r.h].every(Number.isFinite)||r.x<0||r.y<0||r.w<.05||r.h<.025||r.x+r.w>1.000001||r.y+r.h>1.000001)return false;ids.add(a.id);}}
 return true;
}
export function offerFields(d:Design,offerId:string,barcode:string){const o=d.textEditing?.offer;return o?.offerId===offerId&&o.barcode===barcode?o:undefined;}
export function draftOverride(d:Design,source:{offerId:string;barcode:string;period:string;srp:string;promo:string}){
 const o=offerFields(d,source.offerId,source.barcode);if(!o)return false;
 const differs=(v:string|undefined,actual:string)=>v!==undefined&&(v.trim()===""||actual.trim()===""||!Number.isFinite(Number(v))||Number(v)!==Number(actual));
 return differs(o.srp,source.srp)||differs(o.promo,source.promo)||(o.period!==undefined&&o.period.trim()!==source.period.trim());
}
export function wordartsOf(d:Design):WordArt[]{return d.textEditing?.wordarts??(d.wordart?[{id:"legacy-wordart",value:d.wordart,rect:clampLayer({x:d.wordartX,y:d.wordartY,w:.19,h:.10}),style:{font:d.font,size:37,color:d.wordartColor,secondary:"#03163f",effect:"outline",bold:true,align:"center"},rotation:0,opacity:1,hidden:false,locked:false}]:[]);}
export function newWordart(value:string,count:number):WordArt{return {id:"wordart-"+crypto.randomUUID(),value,rect:clampLayer({x:.30+(count%5)*.025,y:.37+(count%5)*.025,w:.40,h:.10}),style:{font:"Arial Black",size:48,color:"#e61721",secondary:"#ffffff",effect:"outline",bold:true,align:"center"},rotation:0,opacity:1,hidden:false,locked:false};}
export function Appearance({prefix,value,fallback,change}:{prefix:string;value:TextStyle;fallback:TextStyle;change:(v:TextStyle)=>void}){
 const current={...fallback,...Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined))};
 const set=(p:Partial<TextStyle>)=>change({...value,...p});
 return <div className="mp-controls">
 <label>{prefix} font<select aria-label={prefix+" font"} value={value.font??""} onChange={e=>set({font:e.target.value||undefined})}><option value="">Default ({fallback.font??"Arial"})</option><FontOptions/></select></label>
 <FontSample font={current.font??"Arial"} weight={current.bold===false?400:900} italic={!!current.italic}/>
 <label>{prefix} font size (px)<input aria-label={prefix+" font size (px)"} type="number" min={8} max={300} placeholder="Auto" value={value.size??""} onChange={e=>set({size:e.target.value===""?undefined:Math.max(8,Math.min(300,Number(e.target.value)))})}/></label>
 <div className="mp-grid"><label>{prefix} color<input aria-label={prefix+" color"} type="color" value={current.color??"#111111"} onChange={e=>set({color:e.target.value})}/></label><label>{prefix} effect color<input aria-label={prefix+" effect color"} type="color" value={current.secondary??"#03163f"} onChange={e=>set({secondary:e.target.value})}/></label></div>
 <label>{prefix} effect<select aria-label={prefix+" effect"} value={value.effect??""} onChange={e=>set({effect:(e.target.value||undefined) as TextStyle["effect"]})}><option value="">Default</option><option value="flat">Solid</option><option value="outline">Outline</option><option value="shadow">Shadow</option><option value="3d">3D</option><option value="gradient">Gradient</option></select></label>
 <div className="mp-row"><label><input type="checkbox" checked={current.bold??true} onChange={e=>set({bold:e.target.checked})}/> Bold</label><label><input type="checkbox" checked={current.italic??false} onChange={e=>set({italic:e.target.checked})}/> Italic</label></div>
 <label>{prefix} text alignment<select aria-label={prefix+" text alignment"} value={value.align??""} onChange={e=>set({align:(e.target.value||undefined) as TextStyle["align"]})}><option value="">Default</option><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
 <button type="button" onClick={()=>change({})}>Reset {prefix.toLowerCase()} appearance</button>
 </div>;
}
export function WordartProperties({art,change,remove,duplicate,canDuplicate,front,back}:{art:WordArt;change:(p:Partial<WordArt>)=>void;remove:()=>void;duplicate:()=>void;canDuplicate:boolean;front:()=>void;back:()=>void}){
 return <div className="mp-controls"><h3>WordArt properties</h3><fieldset className="mp-controls" disabled={art.locked}>
 <label>WordArt text<textarea aria-label="WordArt text" maxLength={180} value={art.value} onChange={e=>change({value:e.target.value})}/></label>
 <Appearance prefix="WordArt" value={art.style} fallback={{font:"Arial Black",size:48,color:"#e61721",secondary:"#ffffff",effect:"outline",bold:true,align:"center"}} change={style=>change({style})}/>
 <div className="mp-grid">{(["x","y","w","h"] as const).map(k=><label key={k}>{({x:"Left",y:"Top",w:"Width",h:"Height"})[k]} (%)<input type="number" min={0} max={100} value={Math.round(art.rect[k]*100)} onChange={e=>change({rect:clampLayer({...art.rect,[k]:Number(e.target.value)/100})})}/></label>)}</div>
 <label>WordArt rotation (°)<input type="number" min={-180} max={180} value={art.rotation} onChange={e=>change({rotation:Math.max(-180,Math.min(180,Number(e.target.value)))})}/></label>
 <label>WordArt opacity (%)<input type="range" min={0} max={100} value={Math.round(art.opacity*100)} onChange={e=>change({opacity:Number(e.target.value)/100})}/></label></fieldset>
 <div className="mp-row"><button type="button" onClick={()=>change({locked:!art.locked})}>{art.locked?"Unlock":"Lock"}</button><button type="button" onClick={()=>change({hidden:!art.hidden})}>{art.hidden?"Show":"Hide"}</button><button type="button" disabled={!canDuplicate} onClick={duplicate}>Duplicate WordArt</button><button type="button" onClick={remove}>Delete WordArt</button></div>
 <div className="mp-row"><button type="button" onClick={back}>Back of WordArt</button><button type="button" onClick={front}>Front of WordArt</button></div></div>;
}
export function TextProperties({layer,design,source,change,changeFooter}:{layer:string;design:Design;source:TextSource;change:(d:Design)=>void;changeFooter:(k:FooterKey,v:string)=>void}){
 const edit=design.textEditing??{},over=offerFields(design,source.offerId,source.barcode);
 const patch=(p:Partial<Design>)=>change({...design,...p});
 const setOffer=(key:"details"|"period"|"srp"|"promo",value:string|undefined)=>patch({textEditing:{...edit,offer:{offerId:source.offerId,barcode:source.barcode,...over,[key]:value}}});
 const style=(key:TextSlot,prefix:string,fallback:TextStyle={})=><Appearance prefix={prefix} value={edit.styles?.[key]??{}} fallback={{font:design.font,color:design.ink,bold:true,...fallback}} change={v=>patch({textEditing:{...edit,styles:{...edit.styles,[key]:v}}})}/>;
 const field=(key:"details"|"period"|"srp"|"promo",name:string)=><div className="mp-controls"><label>{name}{key==="details"?<textarea aria-label={name} maxLength={300} value={over?.[key]??source[key]} onChange={e=>setOffer(key,e.target.value)}/>:<input aria-label={name} type="text" inputMode={key==="srp"||key==="promo"?"decimal":"text"} maxLength={key==="srp"||key==="promo"?20:300} value={over?.[key]??source[key]} onChange={e=>{const v=e.target.value;if((key==="srp"||key==="promo")&&!/^\d*(?:\.\d{0,2})?$/.test(v))return;setOffer(key,v);}}/>}</label><button type="button" onClick={()=>setOffer(key,undefined)}>Use source {name.toLowerCase()}</button></div>;
 if(layer==="headline")return <div className="mp-controls"><label>Headline text<textarea aria-label="Headline text" maxLength={180} value={design.headline} onChange={e=>patch({headline:e.target.value})}/></label>{style("headline","Headline",{effect:design.effect,align:"center"})}</div>;
 if(layer==="subtitle")return <div className="mp-controls"><label>Subtitle text<input aria-label="Subtitle text" maxLength={180} value={design.subtitle} onChange={e=>patch({subtitle:e.target.value})}/></label>{style("subtitle","Subtitle",{align:"center"})}</div>;
 if(layer==="details")return <div className="mp-controls">{field("details","Product description / model")}{style("details","Description",{align:"right"})}</div>;
 if(layer==="period")return <div className="mp-controls">{field("period","Promotion period")}{style("period","Period",{color:"#06378e",align:"center"})}<small>Changed dates remain draft only until they match the verified memo.</small></div>;
 if(layer==="price")return <div className="mp-controls">{field("srp","SRP amount")}{style("srp","SRP",{color:design.priceStyle?.srpText??"#111111",align:"center"})}{field("promo","Promo amount")}{style("promo","Promo",{color:design.priceStyle?.promoText??"#ffffff",align:"center"})}<small>Manual amounts are draft only. Restore source amounts or select the correct approved memo before public export.</small></div>;
 if(layer==="footer")return <div className="mp-controls">{(["terms","freebie","branchName","contact"] as const).map(k=><label key={k}>{({terms:"Public terms",freebie:"Freebie",branchName:"Branch name",contact:"Contact numbers"})[k]}<textarea maxLength={200} value={source[k]} onChange={e=>changeFooter(k,e.target.value)}/></label>)}{style("terms","Terms",{align:"center"})}{style("branch","Branch",{align:"center"})}</div>;
 return null;
}
export function drawWordarts(ctx:CanvasRenderingContext2D,d:Design,w:number,h:number){
 if(d.textEditing?.wordarts===undefined)return;
 for(const a of wordartsOf(d)){
 if(a.hidden||!a.value.trim()||a.opacity===0)continue;
 const {x,y,w:ww,h:hh}=a.rect,width=ww*w,height=hh*h,s=a.style,lines=a.value.split("\n"),size=Math.max(1,Math.min(s.size??48,height/(lines.length*1.22))),step=size*1.15;
 ctx.save();ctx.translate((x+ww/2)*w,(y+hh/2)*h);ctx.rotate(a.rotation*Math.PI/180);ctx.globalAlpha=a.opacity;
 ctx.font=(s.italic?"italic ":"")+(s.bold===false?"400 ":"900 ")+size+"px "+fontStack(s.font??"Arial Black");ctx.textAlign=s.align??"center";ctx.textBaseline="middle";
 const tx=s.align==="left"?-width/2+4:s.align==="right"?width/2-4:0,maxWidth=Math.max(1,width-8);
 const effect=s.effect??"outline",secondary=s.secondary??"#ffffff";
 if(effect==="gradient"){const g=ctx.createLinearGradient(0,-height/2,0,height/2);g.addColorStop(0,s.color??"#e61721");g.addColorStop(1,secondary);ctx.fillStyle=g;}else ctx.fillStyle=s.color??"#e61721";
 ctx.lineJoin="round";
 if(effect==="shadow"){ctx.shadowColor=secondary;ctx.shadowBlur=Math.max(2,size*.1);ctx.shadowOffsetX=size*.06;ctx.shadowOffsetY=size*.09;}
 if(effect==="outline"){ctx.strokeStyle=secondary;ctx.lineWidth=Math.max(2,size*.11);}
 lines.forEach((line,i)=>{const ty=(i-(lines.length-1)/2)*step;
 if(effect==="3d"){ctx.save();ctx.fillStyle=secondary;for(let j=Math.max(2,Math.round(size*.10));j>=1;j--)ctx.fillText(line,tx+j,ty+j,maxWidth);ctx.restore();}
 if(effect==="outline")ctx.strokeText(line,tx,ty,maxWidth);ctx.fillText(line,tx,ty,maxWidth);});ctx.restore();
 }
}
