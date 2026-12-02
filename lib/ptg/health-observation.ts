"use client";
// Local metadata only; never store or publish tokens, URLs, bodies or error text.
type HealthKind="auth"|"data"|"editor";
type HealthState="loading"|"verified"|"partial"|"unavailable"|"restricted"|"signed_out"|"maintenance";
export function healthSignal(kind:HealthKind,state:HealthState){
 if(typeof document==="undefined")return;
 document.documentElement.setAttribute("data-bl-health-"+kind,state);
 document.documentElement.setAttribute("data-bl-health-"+kind+"-at",String(Date.now()));
}
export function healthResponse(kind:HealthKind,response:Response,ok:boolean,availability?:string){
 healthSignal(kind,availability&&["MAINTENANCE_MODE","MASTER_SYSTEM","BRANCH_OFF","BRANCH_UNAVAILABLE"].includes(availability)?"maintenance":ok&&response.ok?"verified":[401,403].includes(response.status)?"restricted":"unavailable");
}
export function clearHealth(){
 if(typeof document==="undefined")return;
 healthSignal("auth","signed_out");
 for(const kind of ["data","editor"]){document.documentElement.removeAttribute("data-bl-health-"+kind);document.documentElement.removeAttribute("data-bl-health-"+kind+"-at");}
}
