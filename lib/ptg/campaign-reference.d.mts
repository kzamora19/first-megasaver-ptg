export interface CampaignReference {schema:string;campaignId:string;title:string;startsOn:string;endsOn:string;branches:{code:string;name:string}[];memoLinks:{label:string;url:string}[]}
export function parseCampaignReference(raw:unknown,branch?:string):CampaignReference;
