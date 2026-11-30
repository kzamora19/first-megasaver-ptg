export type ArtworkOffer={offer_id:string;memo_id:string;barcode:string;description:string;campaign:string;valid_from:string;valid_to:string;source_file:string;source_page:number;price_conflict:boolean;approval_id:string|null;advertised_price:number|null;memo_srp?:number|null;tag_price?:number|null;brand?:string;product_description?:string;category?:string;display_srp?:number|null;srp_source?:string|null};
export const templates: Readonly<Record<"payday"|"holiday"|"standard"|"weekend"|"flash"|"special"|"appliance"|"furniture"|"gadget"|"clearance"|"freebie"|"installment",{label:string;headline:string;background:string;accent:string;ink:string}>>;
export const layouts: Readonly<Record<"square"|"portrait"|"story"|"instagramStory"|"landscape"|"highResolutionSquare",readonly [number,number]>>;
export function validApproval(offer:ArtworkOffer|null|undefined,today:string):boolean;
export function sameApproval(saved:ArtworkOffer|null|undefined,latest:ArtworkOffer|null|undefined,today:string):boolean;
export function selectedPromoPrice(offer:ArtworkOffer|null|undefined,today:string):number|null;
export function sameSelectedPromo(saved:ArtworkOffer|null|undefined,latest:ArtworkOffer|null|undefined,today:string):boolean;
export function safeFileName(barcode:string):string;
export function storeZip(entries:{name:string;bytes:Uint8Array<ArrayBuffer>}[]):Blob;
