import test from "node:test";
import assert from "node:assert/strict";
import { positionedPromotionRows } from "./promotion-pdf-layout.mjs";

const item = (text, x, y, width = 20, height = 6) => ({
  text, transform: [1, 0, 0, 1, x, 612 - y], width, height
});
const header = [
  item("BRAND", 32, 191), item("CATEGORY", 81, 191, 35),
  item("BARCOD", 132, 191, 24), item("E", 142, 197, 4),
  item("MODEL", 186, 191, 20), item("SRP", 244, 191, 10),
  item("CASH", 289, 191, 14), item("PAYMENT", 284, 197, 24), item("ONLY", 288, 202, 16),
  item("TAG THIS", 330, 216, 28), item("CARD / DEFERRED", 326, 168, 36),
  ...[6, 9, 12, 18, 24].map((m, i) => item(m + " Months 0%", 382 + 44 * i, 168, 34)),
  item("REMARKS", 668, 168, 30),
  ...Array.from({length: 5}, (_, i) => item("H.C / CARD", 383 + 44 * i, 190, 30)),
];
const row = (y, tag) => [
  item("TEST", 38, y, 18), item("WASHER", 72, y, 45),
  item("00012345", 133, y, 23), item("ABC100", 169, y, 19),
  item("₱15,000.00", 234, y, 27), item("₱12,345.67", 278, y, 25),
  ...(tag ? [item("13,000", 338, y, 14)] : []),
  ...["13,100", "13,200", "13,300", "13,400", "13,500"].map((x, i) => item(x, 388 + 44 * i, y, 15)),
];
test("layered split headers preserve distinct cash and tagged prices including centavos and continuation rows", () => {
  const rows = positionedPromotionRows({ sourceName: "synthetic.pdf", pages: [
    { number: 1, items: [...header, ...row(242, true)] },
    { number: 2, items: row(80, false) },
  ] });
  assert.equal(rows.length, 2);
  for (const entry of rows) {
    assert.equal(entry.barcode, "00012345");
    assert.equal(entry.memoSrp, 15000);
    assert.equal(entry.cashPayment, 12345.67);
    assert.deepEqual(entry.installments.map(term => term.amount), [13100, 13200, 13300, 13400, 13500]);
    assert.deepEqual(entry.warnings, []);
  }
  assert.equal(rows[0].tagPrice, 13000);
  assert.equal(rows[1].tagPrice, null);
});

test("continuation rows before a repeated heading are not discarded", () => {
  const rows = positionedPromotionRows({ sourceName: "synthetic.pdf", pages: [
    { number: 1, items: [...header, ...row(242, true)] },
    { number: 2, items: [...row(30, true), ...header, ...row(242, true)] },
  ] });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(entry => entry.tagPrice), [13000, 13000, 13000]);
  assert.ok(rows.every(entry => entry.warnings.length === 0));
});

test("split-page header inherits the preceding installment layout only with matching anchors", () => {
  const partialHeader = header.filter(item => !/Months 0%|^REMARKS$/.test(item.text));
  const rows = positionedPromotionRows({ sourceName: "synthetic.pdf", pages: [
    { number: 1, items: [...header, ...row(242, true)] },
    { number: 2, items: [...partialHeader, ...row(242, true)] },
    { number: 3, items: row(80, true) },
  ] });
  assert.equal(rows.length, 3);
  for (const entry of rows) {
    assert.equal(entry.tagPrice, 13000);
    assert.deepEqual(entry.installments.map(term => term.amount), [13100, 13200, 13300, 13400, 13500]);
    assert.deepEqual(entry.warnings, []);
  }
});
