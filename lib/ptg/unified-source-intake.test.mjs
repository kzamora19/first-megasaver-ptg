import test from "node:test";
import assert from "node:assert/strict";
import {reviewIntake,groupIntake,restrictedMemoHint} from "./unified-source-intake.ts";
const file=(name,body)=>new File([body],name);
test("mixed source intake requires explicit PDF routing and skips identical renamed content",async()=>{
 const rows=await reviewIntake([file("stock.csv","x,y\n1,2"),file("promo.pdf","%PDF-1.7 promotion"),file("copy.pdf","%PDF-1.7 promotion"),file("SUBCON-86.pdf","%PDF-1.7 restricted")]);
 assert.equal(rows[0].route,"workbook");assert.equal(rows[1].route,"");assert.equal(rows[2].duplicateOf,"promo.pdf");assert.equal(rows[3].route,"subdealer");
 assert.throws(()=>groupIntake(rows),/Resolve/);
 rows[1].route="promotion";
 const g=groupIntake(rows);assert.equal(g.workbook.length,1);assert.equal(g.promotion.length,1);assert.equal(g.subdealer.length,1);
 rows[3].route="promotion";assert.throws(()=>groupIntake(rows),/Restricted/);
});
test("unsupported and mislabeled inputs are rejected before reviews open",async()=>{
 const rows=await reviewIntake([file("bad.pdf","not a pdf"),file("bad.json","{}")]);
 assert.ok(rows.every(r=>r.error));assert.throws(()=>groupIntake(rows),/Resolve/);
 assert.equal(restrictedMemoHint("SUBD2026-327"),true);assert.equal(restrictedMemoHint("Special marketing memo"),false);
 await assert.rejects(reviewIntake([file("same.csv","a"),file("same.csv","b")]),/unique/);
});

test("a restricted duplicate filename cannot bypass the private route using an ordinary first filename",async()=>{
 const rows=await reviewIntake([file("renamed.pdf","%PDF-1.7 identical"),file("SUBCON-86.pdf","%PDF-1.7 identical")]);
 assert.equal(rows[0].route,"subdealer");
 rows[0].route="promotion";
 assert.throws(()=>groupIntake(rows),/Restricted/);
});
