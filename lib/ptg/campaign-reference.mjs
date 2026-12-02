const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const str=(v,max)=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
export function parseCampaignReference(raw,branch=""){
 if(!raw||raw.schema!=="branchline-campaign-reference-v1"||typeof raw.campaignId!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.campaignId)||!str(raw.title,120)||!date(raw.startsOn)||!date(raw.endsOn)||raw.startsOn>raw.endsOn||!Array.isArray(raw.branches)||!raw.branches.length||raw.branches.length>100)throw Error("Invalid campaign reference packet.");
 const branches=raw.branches.map(b=>{if(!str(b?.code,40)||!str(b?.name,160))throw Error("Campaign branch code/name unavailable.");return {code:b.code,name:b.name};});
 if(branch&&!branches.some(b=>b.code===branch))throw Error("The selected branch is outside this reference packet.");
 const memoLinks=(Array.isArray(raw.memoLinks)?raw.memoLinks:[]).slice(0,30).flatMap(l=>{if(!str(l?.label,120)||!str(l?.url,2000))return [];try{const u=new URL(l.url);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password?[{label:l.label,url:u.href}]:[];}catch{return [];}});
 return {schema:raw.schema,campaignId:raw.campaignId,title:raw.title,startsOn:raw.startsOn,endsOn:raw.endsOn,branches,memoLinks};
}
