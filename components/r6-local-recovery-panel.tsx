"use client";
type RecoveryControls={
 ready:boolean;status:string;saving:boolean;dirty:boolean;failure:string|null;revision:number;
 hasCurrent:boolean;hasPrevious:boolean;restore:(previous?:boolean)=>Promise<void>;
 startNew:()=>void;save:(retry?:boolean)=>Promise<void>;retrieveLatest:()=>Promise<void>;retry:()=>Promise<void>;
 downloadRecovery:()=>void;importRecovery:(file?:File)=>Promise<void>;
};
export default function LocalRecoveryPanel({draft}:{draft:RecoveryControls}){
 return <section aria-label="Local project recovery" data-r6-revision={draft.revision} data-r6-dirty={String(draft.dirty)} data-r6-pending={String(draft.saving)} data-r6-failure={draft.failure??""}>
  <h3>Local project recovery</h3><p role="status">{draft.status}</p>
  <p><strong>{draft.saving?"Local storage operation in progress":draft.failure?"Local save requires attention":draft.dirty?"Unsaved edits":draft.ready?"Locally saved":"Awaiting recovery choice"}</strong>{draft.revision>0?" · committed revision "+draft.revision:""}. Local sample storage only; not synchronized to a server.</p>
  <div className="mp-row" style={{display:"flex",gap:6,flexWrap:"wrap"}}>
   <button disabled={!draft.ready||draft.saving||!!draft.failure} onClick={()=>void draft.save()}>Save project</button>
   <button disabled={!draft.hasCurrent||draft.saving} onClick={()=>void draft.restore()}>Restore saved draft</button>
   <button disabled={!draft.hasPrevious||draft.saving} onClick={()=>void draft.restore(true)}>Restore previous version</button>
   <button disabled={draft.saving} onClick={()=>void draft.retrieveLatest()}>Retrieve latest</button>
   {!draft.ready&&draft.hasCurrent&&!draft.failure&&<button disabled={draft.saving} onClick={draft.startNew}>Start new draft</button>}
   {draft.failure==="storage"&&<button disabled={draft.saving} onClick={()=>void draft.retry()}>Retry local storage</button>}
   <button disabled={draft.saving} onClick={draft.downloadRecovery}>Download recovery copy</button>
  </div>
  <label>Open recovery copy <input type="file" accept=".json,application/json" disabled={draft.saving} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void draft.importRecovery(file);}}/></label>
  <small>Autosave preserves the latest committed revision and its predecessor. Download a recovery copy before replacing unsaved edits. A forced crash before the next commit may lose the newest edits.</small>
 </section>;
}
