export type DraftRevision<T>={version:1;revision:number;savedAt:string;value:T};
export type DraftRecord<T>={current:DraftRevision<T>;previous?:DraftRevision<T>};
export const draftKeys:readonly string[];
export const MAX_BACKUP_BYTES:number;
export class DraftRecoveryError extends Error{code:string;constructor(code:string,message:string);}
export function validRevision<T>(revision:unknown,validate:(v:unknown)=>v is T):revision is DraftRevision<T>;
export function inspectDraft<T>(record:unknown,validate:(v:unknown)=>v is T):{current?:DraftRevision<T>;previous?:DraftRevision<T>;damaged:boolean};
export function nextDraft<T>(record:unknown,value:T,expected:number,validate:(v:unknown)=>v is T,now?:string):DraftRecord<T>;
export function encodeDraftBackup<T>(key:string,value:T,validate:(v:unknown)=>v is T):string;
export function decodeDraftBackup<T>(key:string,encoded:string,validate:(v:unknown)=>v is T):T;

export function repairDraft<T>(record:unknown,value:T,validate:(v:unknown)=>v is T,now?:string):DraftRecord<T>;
