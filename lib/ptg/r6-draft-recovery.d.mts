export type DraftRevision<T>={version:1;revision:number;token?:string;savedAt:string;value:T};
export type DraftIdentity={revision:number;token:string|null};
export function draftIdentity(revision?:{revision:number;token?:string}):DraftIdentity;
export type DraftRecord<T>={current:DraftRevision<T>;previous?:DraftRevision<T>};
export const draftKeys:readonly string[];
export const MAX_BACKUP_BYTES:number;
export class DraftRecoveryError extends Error{code:string;constructor(code:string,message:string);}
export function validRevision<T>(revision:unknown,validate:(v:unknown)=>v is T):revision is DraftRevision<T>;
export function inspectDraft<T>(record:unknown,validate:(v:unknown)=>v is T):{current?:DraftRevision<T>;previous?:DraftRevision<T>;damaged:boolean};
export function nextDraft<T>(record:unknown,value:T,expected:DraftIdentity,validate:(v:unknown)=>v is T,now?:string,token?:string):DraftRecord<T>;
export function encodeDraftBackup<T>(key:string,value:T,validate:(v:unknown)=>v is T):string;
export function decodeDraftBackup<T>(key:string,encoded:string,validate:(v:unknown)=>v is T):T;

export function repairDraft<T>(record:unknown,value:T,validate:(v:unknown)=>v is T,now?:string,token?:string):DraftRecord<T>;
