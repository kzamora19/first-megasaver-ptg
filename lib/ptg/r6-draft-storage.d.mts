import type {DraftRecord,DraftIdentity} from "./r6-draft-recovery.mjs";
export function readRecord(key:string):Promise<unknown>;
export function saveRecord<T>(key:string,value:T,expected:DraftIdentity,validate:(v:unknown)=>v is T):Promise<DraftRecord<T>>;
export function repairRecord<T>(key:string,value:T,validate:(v:unknown)=>v is T):Promise<DraftRecord<T>>;
