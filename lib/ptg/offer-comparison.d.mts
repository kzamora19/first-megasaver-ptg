export interface VisibleOffer {
 id?: string; barcode?: string; campaign?: string | null;
 price_memos?: any;
}
export function visibleOffersForBarcode<T extends VisibleOffer>(
 selected: T | null | undefined, results?: readonly T[], queue?: readonly T[],
 options?: { includeSubdealer?: boolean }
): T[];
export function memoEntriesForOffer(product: {
 price_memos?: any | any[] | null
} | null | undefined): any[];

export function visiblePriceTimeline(offers: readonly (VisibleOffer & {selling_starts_on?:string|null;selling_ends_on?:string|null;tag_this?:number;early_print_only?:boolean})[],today:string):{id:string;campaign:string;start:string|null;end:string|null;status:string;price:number|null;early:boolean}[];

export function visibleDailyPriceChanges<T extends VisibleOffer & {selling_starts_on?:string|null;selling_ends_on?:string|null;tag_this?:number;early_print_only?:boolean}>(offers:readonly T[],today:string):{
  newToday:{barcode:string;offers:T[]}[];
  expiringToday:{barcode:string;offers:T[]}[];
  expiringTomorrow:{barcode:string;offers:T[]}[];
  conflicts:{barcode:string;offers:T[]}[];
  replacements:null;
  tomorrow:string;
}|null;

export function collectVisibleOfferPages<T extends VisibleOffer>(
 readPage:(page:number,signal?:AbortSignal)=>Promise<{ok:boolean;page:number;total:number;products:readonly T[]}>,
 options?:{maxPages?:number;pageSize?:5;signal?:AbortSignal;onProgress?:(progress:{pages:number;loaded:number;total:number})=>void}
):Promise<{offers:T[];total:number;pages:number;completeSearch:boolean}>;
