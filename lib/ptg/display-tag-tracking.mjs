// Branch display-tag tracking helpers. Server history is authoritative; these only
// shape it for review and never infer that a tag was printed or installed.
const remarksFor = variant => variant === "UNIT_ONLY" ? "Unit only" : variant === "INSTALLATION" ? "With installation" : variant === "STANDARD" ? "" : variant;
const validDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;

// Policy placeholder until the owner approves an aging rule: open follow-ups older
// than this many days are marked overdue. Visibility never depends on it.
export const defaultOverdueDays = 3;

export function historyFromBoard(board, branch) {
  if (!board || !Array.isArray(board.tags)) throw Error("Saved display history is unavailable.");
  return board.tags.map(tag => {
    const price = Number(tag.price);
    if (typeof tag.barcode !== "string" || !validDate(tag.installedOn) || !(price > 0)) throw Error("Saved display history is invalid.");
    return { branch, barcode: tag.barcode, campaign: tag.campaign, remarks: remarksFor(tag.variant), installedOn: tag.installedOn, price, confirmed: true };
  });
}

export function flagItemsFromReview(rows) {
  return (rows || []).filter(row => row.status === "Review replacement" && typeof row.newPrice === "number" && row.newPrice > 0)
    .map(row => ({ barcode: row.barcode, campaign: row.campaign, variant: row.variant, new_price: row.newPrice, ...(row.offerId ? { offer_id: row.offerId } : {}) }));
}

export function followUpQueue(open, overdueDays = defaultOverdueDays) {
  if (!Array.isArray(open)) throw Error("Open follow-ups are unavailable.");
  if (!Number.isInteger(overdueDays) || overdueDays < 1) throw Error("Invalid overdue rule.");
  return open.map(item => ({ ...item, targetPrice: Number(item.targetPrice), daysOpen: Number(item.daysOpen) || 0, overdue: (Number(item.daysOpen) || 0) > overdueDays }))
    .sort((a, b) => b.daysOpen - a.daysOpen || String(a.barcode).localeCompare(String(b.barcode)));
}

export function confirmationRequest(item, installedOn, today, randomUUID = () => globalThis.crypto.randomUUID()) {
  if (!validDate(installedOn) || !validDate(today) || installedOn > today) throw Error("Choose the date the tag was physically replaced, not a future date.");
  const price = Number(item?.targetPrice);
  if (!item?.barcode || !(price > 0)) throw Error("Choose an open follow-up to confirm.");
  return { requestId: randomUUID(), barcode: item.barcode, campaign: item.campaign, variant: item.variant, price, installedOn };
}
