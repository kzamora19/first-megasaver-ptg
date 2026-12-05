import test from "node:test";
import assert from "node:assert/strict";
import { compareInstalledTags } from "./installed-tag-review.mjs";
import { confirmationRequest, flagItemsFromReview, followUpQueue, historyFromBoard } from "./display-tag-tracking.mjs";

const board = { tags: [
  { barcode: "000123", campaign: "REGULAR", variant: "UNIT_ONLY", price: "100.00", installedOn: "2026-12-01" },
  { barcode: "000124", campaign: "PAYDAY", variant: "INSTALLATION", price: 200, installedOn: "2026-11-30" },
  { barcode: "000125", campaign: "REGULAR", variant: "STANDARD", price: 50, installedOn: "2026-11-29" },
], open: [], history: [] };
const offer = (barcode, campaign, remarks, tag_this, id) => ({ registry_offer_id: id, eligible_for_price_tag: true, registry_branch_code: "STG", barcode, campaign, remarks, tag_this, selling_starts_on: "2026-12-01", selling_ends_on: "2026-12-31" });

test("saved branch history round-trips through the confirmed-tag comparator with the same variants", () => {
  const history = historyFromBoard(board, "STG");
  const rows = compareInstalledTags(history, [offer("000123", "Regular", "UNIT ONLY", 120, "a"), offer("000124", "Payday", "Free installation", 200, "b"), offer("000125", "Regular", "", 50, "c")], "STG", "2026-12-02");
  assert.deepEqual(rows.map(r => [r.barcode, r.variant, r.status]), [
    ["000123", "UNIT_ONLY", "Review replacement"], ["000124", "INSTALLATION", "Price unchanged"], ["000125", "STANDARD", "Price unchanged"]]);
  assert.deepEqual(flagItemsFromReview(rows), [{ barcode: "000123", campaign: "REGULAR", variant: "UNIT_ONLY", new_price: 120, offer_id: "a" }]);
  assert.throws(() => historyFromBoard({ tags: [{ ...board.tags[0], price: 0 }] }, "STG"), /invalid/);
});

test("tags without a single current approved offer are never flagged", () => {
  const rows = compareInstalledTags(historyFromBoard(board, "STG"), [offer("000123", "Regular", "UNIT ONLY", 120, "a"), offer("000123", "Regular", "UNIT ONLY", 130, "b")], "STG", "2026-12-02");
  assert.equal(flagItemsFromReview(rows).length, 0);
});

test("unconfirmed follow-ups stay listed oldest first and only age into overdue", () => {
  const queue = followUpQueue([{ id: "1", barcode: "B", campaign: "R", variant: "S", targetPrice: "10", flaggedAt: "", daysOpen: 1 },
    { id: "2", barcode: "A", campaign: "R", variant: "S", targetPrice: 12, flaggedAt: "", daysOpen: 9 }]);
  assert.deepEqual(queue.map(q => [q.barcode, q.overdue, q.targetPrice]), [["A", true, 12], ["B", false, 10]]);
  assert.equal(followUpQueue(queue, 10).filter(q => q.overdue).length, 0);
  assert.equal(followUpQueue(queue, 10).length, 2);
});

test("confirmation requires a real past date and carries a fresh request id", () => {
  const item = { barcode: "A", campaign: "REGULAR", variant: "STANDARD", targetPrice: 12 };
  assert.deepEqual(confirmationRequest(item, "2026-12-02", "2026-12-02", () => "r1"), { requestId: "r1", barcode: "A", campaign: "REGULAR", variant: "STANDARD", price: 12, installedOn: "2026-12-02" });
  assert.throws(() => confirmationRequest(item, "2026-12-03", "2026-12-02"), /future/);
  assert.throws(() => confirmationRequest(item, "2026-02-30", "2026-12-02"), /future/);
});
