"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { invokePtgData } from "@/lib/ptg/edge-api";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import type { InstalledTagReview } from "@/lib/ptg/installed-tag-review.mjs";
import { confirmationRequest, flagItemsFromReview, followUpQueue, historyFromBoard, type DisplayTagBoard, type FollowUp } from "@/lib/ptg/display-tag-tracking.mjs";

export const displayTagTrackingEnabled = process.env.NEXT_PUBLIC_PTG_ENABLE_DISPLAY_TAG_TRACKING === "true";

type Props = {
  branchCode: string;
  systemRole: string;
  today: string;
  reviewRows?: readonly InstalledTagReview[];
  onSavedHistory: (history: ReturnType<typeof historyFromBoard>) => void;
};

const peso = (n: number) => "₱" + n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function DisplayTagTracker({ branchCode, systemRole, today, reviewRows, onSavedHistory }: Props) {
  const [board, setBoard] = useState<DisplayTagBoard>();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [dates, setDates] = useState<Record<string, string>>({});
  const canFlag = systemRole === "SYSTEM_ADMIN" || systemRole === "BRANCH_ADMIN";
  const canConfirm = canFlag || systemRole === "BRANCH_USER";
  // The parent remounts this component per branch and role; this guards against late responses after unmount.
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    const session = getPtgAppSessionId();
    const payload = await invokePtgData("ptg-products", { action: "display-tags-board", branchCode });
    if (!live.current || getPtgAppSessionId() !== session) throw Error("Session or branch changed. Load the history again.");
    const next = payload.result as DisplayTagBoard;
    onSavedHistory(historyFromBoard(next, branchCode));
    setBoard(next);
    return next;
  }, [branchCode, onSavedHistory]);

  async function run(work: () => Promise<string>) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { setMessage(await work()); } catch (e) { setMessage(e instanceof Error ? e.message : "Display tag tracking is unavailable."); } finally { setBusy(false); }
  }

  const flags = flagItemsFromReview(reviewRows);
  const queue: FollowUp[] = board ? followUpQueue(board.open) : [];

  return <section aria-label="Branch display tag tracking">
    <h4>Saved branch display history</h4>
    <p>Confirmed tag replacements are saved per branch. Tags flagged for replacement stay listed until staff confirm the new price is physically displayed.</p>
    <button type="button" disabled={busy} onClick={() => void run(async () => { const b = await load(); return "Loaded " + b.tags.length + " confirmed tags and " + b.open.length + " open follow-ups. Compare them against selected offers below."; })}>{busy ? "Working…" : "Load saved branch display history"}</button>
    {canFlag && <button type="button" disabled={busy || !board || !flags.length} onClick={() => void run(async () => {
      const payload = await invokePtgData("ptg-products", { action: "display-tags-flag", branchCode, items: flags });
      const r = payload.result as { opened: number; unchanged: number; superseded: number; alreadyCurrent: number };
      await load();
      return "Flagged " + r.opened + " new, kept " + r.unchanged + " open, updated " + r.superseded + "; " + r.alreadyCurrent + " already at the new price.";
    })}>Flag {flags.length || ""} tags for replacement</button>}
    <p role="status">{message}</p>
    {board && <div style={{ overflowX: "auto" }}>
      <table className="legacy-product-installment-table"><caption>Open replacement follow-ups ({queue.length})</caption>
        <thead><tr><th>Barcode</th><th>Campaign / variant</th><th>New price</th><th>Open</th>{canConfirm && <th>Replaced on</th>}{canConfirm && <th>Confirm</th>}</tr></thead>
        <tbody>{queue.length ? queue.map(item => <tr key={item.id} data-overdue={item.overdue || undefined}>
          <td>{item.barcode}</td><td>{item.campaign} · {item.variant}</td><td>{peso(item.targetPrice)}</td>
          <td>{item.daysOpen} day{item.daysOpen === 1 ? "" : "s"}{item.overdue ? " · Overdue" : ""}</td>
          {canConfirm && <td><input type="date" aria-label={"Replacement date for " + item.barcode} max={today} value={dates[item.id] ?? today} onChange={e => setDates(d => ({ ...d, [item.id]: e.target.value }))} /></td>}
          {canConfirm && <td><button type="button" disabled={busy} onClick={() => void run(async () => {
            const req = confirmationRequest(item, dates[item.id] ?? today, today);
            const payload = await invokePtgData("ptg-products", { action: "display-tags-confirm", branchCode, ...req });
            const r = payload.result as { stillOpen?: boolean };
            await load();
            return r.stillOpen ? "Saved, but the follow-up stays open because the confirmed price differs from the target." : "Replacement confirmed for " + item.barcode + ".";
          })}>Confirm replaced at {peso(item.targetPrice)}</button></td>}
        </tr>) : <tr><td colSpan={canConfirm ? 6 : 4}>No open follow-ups.</td></tr>}</tbody>
      </table>
    </div>}
  </section>;
}
