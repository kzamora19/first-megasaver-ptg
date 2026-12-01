export type LayerRect={x:number;y:number;w:number;h:number};export type LayerKey="logo"|"headline"|"subtitle"|"period"|"photo"|"details"|"price"|"footer";export const layerDefaults:Readonly<Record<LayerKey,LayerRect>>;export const layerKeys:LayerKey[];export function clampLayer(r:LayerRect):LayerRect;export function validLayers(l:unknown):boolean;export function removeEdgeWhite(data:Uint8ClampedArray,w:number,h:number,tolerance?:number):Uint8ClampedArray;export function resizeLayer(rect:LayerRect,width:number,height:number,aspectLocked?:boolean,axis?:"width"|"height"):LayerRect;

export function removeConnectedGap(data:Uint8ClampedArray,w:number,h:number,x:number,y:number,tolerance?:number):Uint8ClampedArray;

export function smoothCutout(data:Uint8ClampedArray,w:number,h:number):Uint8ClampedArray;
export function photoWorkingSize(w:number,h:number):[number,number];
export function adaptiveLogoPanel(inkLuminance:number,backgroundLuminance:number):"none"|"light"|"dark";

export function preserveWhiteCutout(data:Uint8ClampedArray,w:number,h:number,tolerance?:number):Uint8ClampedArray;

export function prepareProductCutout(data:Uint8ClampedArray,w:number,h:number,tolerance?:number,protect?:boolean):Uint8ClampedArray;
export function cutoutStatus(data:Uint8ClampedArray,w:number,h:number):"clean"|"review";
export function smartProductLayout(layers:Record<LayerKey,LayerRect>,canvasRatio?:number,photoRatio?:number):Record<LayerKey,LayerRect>|null;

export function sharpenOpaque(data:Uint8ClampedArray,w:number,h:number,strength?:number):Uint8ClampedArray;
