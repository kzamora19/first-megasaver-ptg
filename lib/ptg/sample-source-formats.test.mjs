import test from "node:test";
import assert from "node:assert/strict";
import {parsePriceMemoRows} from "../price-memos/parse-price-memo.ts";
import {subdealerPeriod,subdealerMemoNumber} from "./subdealer-pdf.ts";
function layout(kiosk){
 const rows=Array.from({length:kiosk?13:14},()=>Array(20).fill(""));
 const put=(r,c,v)=>rows[r-1][c-1]=v;
 put(2,6,"SPECIAL PROMOTIONS MEMO");put(4,kiosk?6:8,"Period Covered: December 01, 2026 - December 31, 2026");
 put(kiosk?5:6,kiosk?6:10,"MEMO NUMBER : QA01-00000001-261201-261231");
 const h=kiosk?10:11, band=kiosk?8:9, cols=kiosk?[9,11,12,14,16]:[12,13,15,17,18];
 for(const [c,v] of [[2,"BRAND"],[3,"CATEGORY"],[4,"BARCODE"],[5,"MODEL"],[7,"SRP"],[kiosk?8:11,"TAG THIS"]])put(h,c,v);
 if(!kiosk)put(h,9," CASH  PAYMENT ONLY ");
 cols.forEach((c,i)=>{put(band,c,[6,9,12,18,24][i]+" Months 0%");put(h,c,"H.C / CARD INSTALLMENT");});
 put(band,kiosk?17:19,"REMARKS");
 const row=kiosk?12:13;
 for(const [c,v] of [[2,"QA BRAND"],[3,"TV"],[4,"00000001"],[5,"QA MODEL"],[7,"₱1,000.00"],[kiosk?8:11,900],[kiosk?17:19,"FREE QA"]])put(row,c,v);
 if(!kiosk)put(row,9,800);
 cols.forEach((c,i)=>put(row,c,910+i));
 return rows;
}
test("source-shaped regular and kiosk MACSBE headers preserve cash, Tag This, all installment columns and remarks",()=>{
 const a=parsePriceMemoRows(layout(false),"regular.xlsx"),b=parsePriceMemoRows(layout(true),"kiosk.xlsx");
 assert.equal(a.memoId,b.memoId);assert.equal(a.memoType,"MEMO_LIST");assert.equal(b.memoType,"KIOSK_MEMO_LIST");
 assert.equal(a.products[0].barcode,"00000001");assert.equal(a.products[0].cash_payment,800);assert.equal(b.products[0].cash_payment,0);
 for(const memo of [a,b]){const p=memo.products[0];assert.equal(p.srp,1000);assert.equal(p.tag_this,900);assert.equal(p.months_6,910);assert.equal(p.months_9,911);assert.equal(p.months_12,912);assert.equal(p.months_18,913);assert.equal(p.months_24,914);assert.equal(p.remarks,"FREE QA");}
});
test("replacement notice does not identify the older Subdealer memo as the new one",()=>{
 const header="SPECIAL PROMOTIONS MEMO Period Covered: DECEMBER 1 TO 31 , 2026 REPLACEMENT TO MEMO NO.: SUB2026-001 SUB2026-002";
 assert.equal(subdealerPeriod(header),"2026-12-01 to 2026-12-31");
 assert.equal(subdealerMemoNumber("SUB2026-002 synthetic.pdf",header),"SUB2026-002");
 assert.throws(()=>subdealerMemoNumber("SUB2026-001 renamed.pdf",header),/current memo/);
});
