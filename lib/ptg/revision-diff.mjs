const variant = value => {
  const remarks = String(value || "").toUpperCase();
  if (/UNIT\s*ONLY|WITHOUT\s*INSTALLATION/.test(remarks)) return "UNIT_ONLY";
  if (/FREE\s*(?:FIRST\s*\d+\s*FT\s*)?INSTALLATION|WITH\s*INSTALLATION/.test(remarks)) return "INSTALLATION";
  return remarks.trim().replace(/\s+/g, " ").slice(0, 80) || "STANDARD";
};

/**
 * Match old/new events only within one database transaction, barcode and
 * product variant. Multiple candidates remain ambiguous (never paired).
 * Pagination boundaries can split transactions; all rows are clearly marked
 * as page-local audit observations rather than fabricated full history.
 */
const amount = value => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};
export function groupPriceRevisionEvents(events = []) {
  const buckets = new Map(), seen = new Set();
  for (const [index,event] of events.entries()) {
    if (!event || !["INSERT","DELETE"].includes(event.operation)) continue;
    const id = event.id;
    if (id != null && seen.has(id)) continue;
    if (id != null) seen.add(id);
    const barcode = String(event.barcode || "").trim();
    const tx = event.transactionId;
    const reliable = Number.isSafeInteger(tx) && tx > 0 && !!barcode && !!String(event.memoNumber||"").trim();
    // Unknown transaction identities and memo numbers cannot form a replacement pair.
    const key = JSON.stringify(reliable ? [tx,event.memoNumber,barcode,variant(event.remarks)] : ["unverified",index]);
    if (!buckets.has(key)) buckets.set(key, {
      key, barcode, transactionId: tx, reliable, before: [], after: [],
    });
    buckets.get(key)[event.operation === "DELETE" ? "before" : "after"].push(event);
  }
  return [...buckets.values()].map(group => {
    const matched = group.reliable && group.before.length === 1 && group.after.length === 1;
    const ambiguous = group.before.length > 1 || group.after.length > 1;
    const oldPrice = group.before.length === 1 ? amount(group.before[0].tagThis) : null;
    const newPrice = group.after.length === 1 ? amount(group.after[0].tagThis) : null;
    const oldSrp = group.before.length === 1 ? amount(group.before[0].srp) : null;
    const newSrp = group.after.length === 1 ? amount(group.after[0].srp) : null;
    const priceDelta = matched && oldPrice !== null && newPrice !== null ? Math.round((newPrice-oldPrice)*100)/100 : null;
    return {
      key: group.key, barcode: group.barcode, transactionId: group.transactionId,
      status: !group.reliable ? "Unverified transaction — review source" : ambiguous ? "Multiple variants — review source"
        : matched ? "Replacement (both sides recorded)"
        : group.before.length ? "Removed row (page-local)" : "Imported row (page-local)",
      oldPrice, newPrice, oldSrp, newSrp, priceDelta,
      importedBy: group.after[0]?.importedBy || group.before[0]?.importedBy || "—",
      recordedAt: group.after[0]?.recordedAt || group.before[0]?.recordedAt || "",
      sourcePeriod: group.after[0]?.sourcePeriod || group.before[0]?.sourcePeriod || "",
    };
  }).sort((a,b) => (Number(b.transactionId)||0) - (Number(a.transactionId)||0) || a.barcode.localeCompare(b.barcode));
}
