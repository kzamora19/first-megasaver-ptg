export interface InstalledTagReview {key:string;barcode:string;campaign:string;variant:string;installedOn:string;oldPrice:number;newPrice:number|null;status:string}
export function compareInstalledTags(history:unknown,verifiedOffers:readonly object[],branch:string,today:string):InstalledTagReview[];
