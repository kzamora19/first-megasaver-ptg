export interface CatalogComparison{barcode:string;state:"matches"|"missing"|"ambiguous"|"differs";fields:string[]}
export function reconcileCatalogRows(expected:readonly Record<string,string>[],actual:readonly object[]):CatalogComparison[];
