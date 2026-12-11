"use client";

import { useState, useRef } from "react";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import { invokePtgData, usesEdgeData } from "@/lib/ptg/edge-api";
import { inspectSubdealerPdf, type SubdealerPreview } from "@/lib/ptg/subdealer-pdf";

type ImportState = "READY" | "REVIEW" | "IMPORTED" | "SKIPPED" | "FAILED" | "VERIFY";
type Entry = { id: number; fileName: string; preview?: SubdealerPreview; error?: string; state: ImportState };
type ImportResult = { receipt?: {receiptId?:string;recovered?:boolean}; ok?: boolean; summary?: { skipped?: boolean; duplicate?: boolean; totalProducts?: number }; message?: string };

// For SUBCON-86 and SUB2026-327, the final number is the memo sequence.
// Higher sequence numbers resolve conflicts within the same effective start date.
const memoSequence = (memoId: string) => Number(memoId.match(/-(\d+)$/)?.[1] ?? 0);

export default function SubdealerMemoImporter({intakeFiles,verifyPtg,acquireWrite}:{intakeFiles?:File[];verifyPtg?:(id:string)=>Promise<void>;acquireWrite?:()=>()=>void}={}) {
  const [sessionId]=useState(getPtgAppSessionId);
  const lock=useRef(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [duplicateAction, setDuplicateAction] = useState<"SKIP" | "REPLACE">("SKIP");
  const [message, setMessage] = useState("");

  async function selectFiles(files: FileList | File[] | null) {
    if(lock.current || entries.some(e=>e.state==="VERIFY"))return;
    const input = [...(files ?? [])];
    setEntries([]);
    setMessage("");
    if (!input.length) return;
    if(input.length>80||input.reduce((n,f)=>n+f.size,0)>160*1024*1024){setMessage("Select up to 80 PDFs, 160 MB combined.");return;}
    lock.current=true;setBusy(true);
    try {
      if(verifyPtg)await verifyPtg(sessionId);
      const next: Entry[] = [];
      for (const [id, file] of input.entries()) {
        try {
          const preview = await inspectSubdealerPdf(file);
          next.push({ id, fileName: file.name, preview,
            state: preview.issues.length ? "REVIEW" : "READY" });
        } catch (error) {
          next.push({ id, fileName: file.name,
            error: error instanceof Error ? error.message : "Could not read PDF.",
            state: "REVIEW" });
        }
      }
      const identities=new Map<string,Entry>();
      for(const entry of next){if(!entry.preview)continue;const key=entry.preview.memoId+"|"+entry.preview.period.slice(0,10);const prior=identities.get(key);if(prior){for(const item of [prior,entry]){item.state="REVIEW";item.preview!.issues.push("Multiple PDFs have the same memo number and effective start date. Review one original at a time.");}}else identities.set(key,entry);}
      // Equal sequences on different effective dates are independent.
      // Within the same effective start date, distinct memo IDs with equal
      // sequences require manual review.
      const seen = new Map<string, { memoId: string; fileName: string; entry: Entry }>();
      for (const entry of next) {
        const preview = entry.preview;
        if (!preview) continue;
        for (const product of preview.products) {
          const key = preview.period.slice(0, 10) + ":" + product.barcode.replace(/^0+(?=\d)/, "") + ":" + memoSequence(preview.memoId);
          const prior = seen.get(key);
          if (prior && prior.memoId !== preview.memoId) {
            entry.preview!.issues.push("Equal memo sequence for barcode " + product.barcode +
              " in " + prior.fileName + ". Different memo IDs need manual review.");
            prior.entry.preview!.issues.push("Equal memo sequence for barcode " + product.barcode +
              " in " + entry.fileName + ". Different memo IDs need manual review.");
            entry.state = "REVIEW";
            prior.entry.state = "REVIEW";
          } else {
            seen.set(key, { memoId: preview.memoId, fileName: entry.fileName, entry });
          }
        }
      }
      setEntries(next);
      const review = next.filter(item => item.state === "REVIEW").length;
      setMessage(next.length + " PDFs reviewed; " + review +
        " require attention before import. No files have been uploaded.");
    } catch(error){setMessage(error instanceof Error?error.message:"Review failed.");} finally {
      lock.current=false;setBusy(false);
    }
  }

  async function importReady(recover=false) {
    const uncertain=entries.some(e=>e.state==="VERIFY");
    if (!usesEdgeData || busy || lock.current || (uncertain&&!(recover&&intakeFiles))) return;
    // Import ascending by memo sequence within each effective start date.
    const pending = entries.filter(item => item.state === (recover?"VERIFY":"READY") && item.preview)
      .sort((a, b) => a.preview!.period.slice(0, 10).localeCompare(b.preview!.period.slice(0, 10))
        || memoSequence(a.preview!.memoId) - memoSequence(b.preview!.memoId)
        || a.preview!.memoId.localeCompare(b.preview!.memoId));
    if (!pending.length) return;
    if (duplicateAction === "REPLACE" &&
        !window.confirm("Replace matching memo numbers for the same effective start date? Historical periods are preserved.")) return;
    lock.current=true;setBusy(true);
    let imported = 0, skipped = 0, failed = 0;
    let releaseWrite:(()=>void)|undefined;
    try {
      releaseWrite=acquireWrite?.();
      if(intakeFiles){if(verifyPtg)await verifyPtg(sessionId);const result=await invokePtgData("ptg-memos",{action:"memo-capability"});if((result.capability as {version?:number}|undefined)?.version!==1)throw Error("Reviewed memo receipt unavailable. No memo was submitted.");}
      for (const entry of pending) {
        const preview = entry.preview!;
        try {
          if(verifyPtg)await verifyPtg(sessionId);
          else if(!sessionId||sessionId!==getPtgAppSessionId())throw Error("Session changed; reopen the importer.");
          const result = await invokePtgData("ptg-memos", {
            action: intakeFiles?"import-reviewed":"import", importKind: "SUBDEALER_PDF",
            memoId: preview.memoId, period: preview.period,
            memoType: "MEMO_LIST", sourceFile: preview.fileName,
            duplicateAction, products: preview.products,
          }) as ImportResult;
          if (intakeFiles&&typeof result.receipt?.receiptId!=="string")throw Error("Memo receipt could not be verified.");
          if (!result.ok || !result.summary || typeof result.summary.skipped!=="boolean" || !Number.isInteger(result.summary.totalProducts)) throw Error(result.message || "Import result could not be confirmed.");
          const state = result.summary?.skipped ? "SKIPPED" : "IMPORTED";
          if (state === "SKIPPED") skipped++; else imported++;
          setEntries(current => current.map(item => item.id === entry.id ? { ...item, state } : item));
        } catch (error) {
          failed++;
          const known=error instanceof Error&&"status" in error&&[400,401,403,429].includes(Number(error.status));
          setEntries(current => current.map(item => item.id === entry.id ?
            { ...item, state: known?"FAILED":"VERIFY", error: error instanceof Error ? error.message : "Import result unknown." } : item));
          break;
        }
      }
      setMessage("Batch complete: " + imported + " imported, " +
        skipped + " skipped, " + failed + " failed or unconfirmed. Remaining memos were not submitted.");
    } catch(error){setMessage(error instanceof Error?error.message:"Import failed.");} finally {
      releaseWrite?.();lock.current=false;setBusy(false);
    }
  }

  const uncertain=entries.some(e=>e.state==="VERIFY");
  const ready = entries.filter(entry => entry.state === "READY");
  const totals = entries.reduce((s, e) => s + (e.preview?.extractedRows ?? 0), 0);

  return <div className="admin-layout">
    <section className="admin-card">
      <h2>SUBDEALER MEMO IMPORTER</h2>
      <p className="admin-muted">Import subdealer promotional PDF memos. Required fields:
        barcode, brand, model/description, SRP and a price (Tag This or Cash Payment).
        Category is required; missing optional fields remain blank. Tag This falls back to Cash Payment
        only when Tag This is absent. Dates are normalized before import.</p>
      <p className="admin-muted">Choose one or more PDF files. For a ZIP folder,
        extract the PDFs first. Files with missing or misaligned values are held for review;
        nothing is imported automatically.</p>
      {intakeFiles?<button type="button" className="admin-button" disabled={busy||entries.length>0||uncertain} onClick={()=>void selectFiles(intakeFiles)}>Inspect {intakeFiles.length} routed Subdealer PDF(s)</button>:<label className="upload-drop">
        <input type="file" accept=".pdf,application/pdf" multiple disabled={busy||uncertain}
          onChange={event => void selectFiles(event.target.files)} />
        <strong>Select subdealer PDF memos</strong>
        <span>Multiple PDFs · Maximum 20 MB each · Up to 10,000 products per memo</span>
      </label>}
      {uncertain&&<><p role="alert">{intakeFiles?"A memo response is uncertain. Reconcile the identical reviewed request before continuing.":"An import response is uncertain. Check the original memo history and effective date before beginning another batch."} No remaining memos will be submitted.</p>
        {intakeFiles&&<button type="button" className="admin-button" disabled={busy} onClick={()=>{if(window.confirm("Reconcile the identical reviewed Subdealer memo? No replacement will be submitted."))void importReady(true);}}>Reconcile Subdealer memo receipt</button>}</>}
      {message && <p role="status" className="admin-muted">{message}</p>}
      {!!entries.length && <>
        <p><strong>{entries.length} PDF(s)</strong> · {totals.toLocaleString()} detected product rows ·
          {" "}{ready.length} ready to import</p>
        <div className="admin-table-wrap"><table className="admin-table">
          <thead><tr><th>Memo number</th><th>Period</th><th>PDF</th><th>Rows</th><th>Issues</th><th>Status</th></tr></thead>
          <tbody>{entries.map(entry => <tr key={entry.id}>
            <td>{entry.preview?.memoId || "—"}</td><td>{entry.preview?.period || "—"}</td>
            <td>{entry.fileName}</td><td>{entry.preview?.extractedRows ?? "—"}</td>
            <td>{entry.preview?.issues.length ?? (entry.error ? 1 : 0)}</td><td>{entry.state}</td>
          </tr>)}</tbody>
        </table></div>
        {entries.filter(entry => entry.state === "REVIEW" || entry.state === "FAILED" || entry.state === "VERIFY").map(entry =>
          <section className="admin-card" key={entry.id}>
            <h3>{entry.fileName}: review required</h3>
            <ul>{[entry.error, ...(entry.preview?.issues ?? [])].filter(Boolean).slice(0, 20)
              .map((issue, i) => <li key={i}>{issue}</li>)}</ul>
            {(entry.preview?.issues.length ?? 0) > 20 &&
              <p>Additional issues: {(entry.preview?.issues.length ?? 0) - 20}. This memo has not been imported.</p>}
          </section>)}
        {ready.length > 0 && <section className="admin-card">
          <h3>Price preview — first ready memo</h3>
          <p className="admin-muted">Verify the prices against the original PDF before importing.</p>
          <div className="admin-table-wrap"><table className="admin-table">
            <thead><tr><th>Barcode</th><th>Brand</th><th>Category</th><th>Model</th><th>SRP</th><th>Cash Payment</th><th>Tag This</th></tr></thead>
            <tbody>{ready[0].preview!.products.slice(0, 10).map((row, i) => <tr key={row.barcode + ":" + i}>
              <td>{row.barcode}</td><td>{row.brand}</td><td>{row.category}</td><td>{row.model}</td>
              <td>{row.srp.toFixed(2)}</td><td>{row.cash_payment.toFixed(2)}</td>
              <td>{row.tag_this.toFixed(2)}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}
        <label className="admin-field"><span>Existing memo number</span>
          <select disabled={busy} value={duplicateAction}
            onChange={event => setDuplicateAction(event.target.value as "SKIP" | "REPLACE")}>
            <option value="SKIP">Skip existing (recommended)</option>
            {!intakeFiles&&<option value="REPLACE">Replace existing memo and products</option>}
          </select>
        </label>
        <button type="button" className="admin-button" disabled={busy || uncertain || !ready.length || !usesEdgeData}
          onClick={() => void importReady()}>{busy ? "PROCESSING…" : "IMPORT " + ready.length + " SUBDEALER MEMO(S)"}</button>
      </>}
    </section>
  </div>;
}
