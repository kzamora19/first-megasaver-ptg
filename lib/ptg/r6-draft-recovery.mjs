// R6 fictional-data draft recovery protocol; no network, session or production data.
export const draftKeys=Object.freeze(["megaframe","megaflyer","megapost"]);
export const MAX_BACKUP_BYTES=96*1024*1024;
export class DraftRecoveryError extends Error {
 constructor(code,message){super(message);this.name="DraftRecoveryError";this.code=code;}
}
const validKey=key=>draftKeys.includes(key);
export function validRevision(revision,validate){
 try{return !!revision&&revision.version===1&&Number.isSafeInteger(revision.revision)&&revision.revision>=1&&typeof revision.savedAt==="string"&&Number.isFinite(Date.parse(revision.savedAt))&&validate(revision.value)===true;}catch{return false;}
}
export function inspectDraft(record,validate){
 if(record===undefined)return {current:undefined,previous:undefined,damaged:false};
 const current=validRevision(record?.current,validate)?record.current:undefined;
 const previous=validRevision(record?.previous,validate)&&(!current||record.previous.revision<current.revision)?record.previous:undefined;
 return {current,previous,damaged:!current||(record?.previous!==undefined&&!previous)};
}
export function nextDraft(record,value,expected,validate,now=new Date().toISOString()){
 if(!Number.isSafeInteger(expected)||expected<0||expected===Number.MAX_SAFE_INTEGER)throw new DraftRecoveryError("invalid","Draft revision is invalid.");
 const inspected=inspectDraft(record,validate);
 if(inspected.damaged)throw new DraftRecoveryError("damaged","Stored draft history is damaged. Export your edits and recover a valid version before saving.");
 if((inspected.current?.revision??0)!==expected)throw new DraftRecoveryError("conflict","A newer draft exists in another window. Your edits are still in this editor. Download a recovery copy before retrieving it.");
 if(!validate(value)||!Number.isFinite(Date.parse(now)))throw new DraftRecoveryError("invalid","Draft is invalid; saved history was not changed.");
 return {current:{version:1,revision:expected+1,savedAt:now,value},...(inspected.current?{previous:inspected.current}:{})};
}
export function encodeDraftBackup(key,value,validate){
 if(!validKey(key)||!validate(value))throw new DraftRecoveryError("invalid","Only a valid local sample project can be backed up.");
 const encoded=JSON.stringify({schema:"branchline-r6-sample-recovery",version:1,key,value});
 if(new TextEncoder().encode(encoded).byteLength>MAX_BACKUP_BYTES)throw new DraftRecoveryError("size","Recovery copy exceeds the 96 MB limit.");
 return encoded;
}
export function decodeDraftBackup(key,encoded,validate){
 if(!validKey(key)||typeof encoded!=="string"||new TextEncoder().encode(encoded).byteLength>MAX_BACKUP_BYTES)throw new DraftRecoveryError("size","Recovery copy exceeds the limit or is invalid.");
 let parsed;try{parsed=JSON.parse(encoded);}catch{throw new DraftRecoveryError("invalid","Recovery copy is not valid JSON.");}
 if(parsed?.schema!=="branchline-r6-sample-recovery"||parsed.version!==1||parsed.key!==key||!validate(parsed.value))throw new DraftRecoveryError("invalid","Recovery copy is incompatible with this local sample editor.");
 return parsed.value;
}

// Explicit repair only: retain the damaged original in a separate quarantine
// record in the same transaction. Never treat malformed history as an empty draft.
export function repairDraft(record,value,validate,now=new Date().toISOString()){
 const inspected=inspectDraft(record,validate);
 if(!inspected.damaged)throw new DraftRecoveryError("conflict","Storage changed; retrieve the latest revision instead.");
 if(!validate(value)||!Number.isFinite(Date.parse(now)))throw new DraftRecoveryError("invalid","Recovery copy is invalid.");
 const prior=inspected.current??inspected.previous;
 if(prior?.revision===Number.MAX_SAFE_INTEGER)throw new DraftRecoveryError("damaged","Revision number cannot be safely advanced.");
 return {current:{version:1,revision:(prior?.revision??0)+1,savedAt:now,value},...(prior?{previous:prior}:{})};
}
