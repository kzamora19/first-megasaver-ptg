import test from "node:test";
import assert from "node:assert/strict";
import { positionedPromotionRows, compactPromotionPeriod } from "./promotion-pdf-layout.mjs";

// Coordinates represent the compact and expanded stacked header layouts.
const items=rows=>rows.map(([text,x,y,width])=>({text,transform:[1,0,0,1,x,y],width,height:5}));
const gadgetHeader=items([["BRAND",96.5,462.3,13.7],["CATEGORY",146.2,462.3,20.6],["BARCODE",192.9,462.3,18.4],["MODEL",246.3,462.8,14.2],["SRP",301.9,462.3,7.1],[" CASH  PAYMENT ",325.1,465.7,33.5],["ONLY",335.7,459.9,11.5],["TAG THIS",370.7,462.3,18.5],["CARD / DEFERRED",362.9,487.7,34.3],["6 Months 0%",406,487.7,24.6],["9 Months 0%",441.8,488.1,24.6],["12 Months 0%",474.9,488.1,26.8],["18 Months 0%",507.5,487.7,26.8],["24 Months 0%",538.3,487.7,26.8],["REMARKS",637.5,487.7,18.7]]);
const gadgetRow=items([["CANON",94.2,444.7,18.1],["SCANNER",145.1,444.7,22.7],["00046297",190.6,444.7,23],["LIDE 300",242.5,445.2,21.6],["₱4,160.00",289.7,444.7,23.6],["₱3,933.00",323.2,445.2,23.6],["₱3,933.00",361.7,444.7,23.6],["₱4,193.00",400.5,444.7,21.7],["₱4,331.00",438.2,445.2,23.6],["₱4,479.00",472.1,445.2,23.6],["₱0.00",506.7,444.7,13.5],["₱0.00",537.4,444.7,13.5]]);
const applianceHeader=items([["BRAND",20,456,23.5],["CATEGORY",64.5,456,35.1],["BARCODE MODEL",121.8,456,57.5],["SRP",252.5,456,12.3],[" CASH  PAYMENT ",292.6,460.5,47.5],["ONLY",292.6,452,16.3],["TAG THIS",353.3,437.6,57.9],["CARD / DEFERRED",357.8,505.5,48.5],["6 Months 0%",412.7,505.5,35.1],["9 Months 0%",473.8,505.5,35.1],["12 Months 0%",534.9,505.5,38.3],["18 Months 0%",596,505.5,38.3],["24 Months 0%",657.1,505.5,38.3],["REMARKS",832.5,516.2,26.6]]);
const applianceRow=items([["HANABISHI",19.9,415.2,32.9],["TV",64.3,415.2,7.4],["54405",121.7,415.3,18],["HLED-32HDDGSMT-8G",155.1,415.3,70.2],["₱11,999.00",257.1,415.3,33.1],["7,091.97",290.2,415.3,59.6],["7,403",393.4,415.5,14.7],["7,561",454.7,414.3,14.6],["7,811",515.8,414.3,14.6],["8,077",576.9,414.3,14.6],["8,670",638,414.3,14.6],["9,356",699.1,414.3,14.6],["FREE TOUGH MAMA E. FAN VELOCITY 9INCH NTMVF-9",759.9,415.3,171.3]]);
const parse=(...pages)=>positionedPromotionRows({sourceName:"fixture.pdf",pages:pages.map((items,i)=>({number:i+1,items}))});
test("compact stacked header preserves eight distinct printed prices and barcode zeros",()=>{
 const [r]=parse([...gadgetHeader,...gadgetRow]);
 assert.equal(r.barcode,"00046297"); assert.equal(r.tagPrice,3933); assert.equal(r.cashPayment,3933); assert.equal(r.memoSrp,4160);
 assert.deepEqual(r.installments.map(t=>t.amount),[4193,4331,4479,0,0]); assert.deepEqual(r.warnings,[]);
});
test("expanded stacked header and merged barcode/model header separate cash and tag price",()=>{
 const [r]=parse([...applianceHeader,...applianceRow]);
 assert.equal(r.barcode,"54405"); assert.equal(r.description,"HLED-32HDDGSMT-8G"); assert.equal(r.tagPrice,7403); assert.equal(r.cashPayment,7091.97); assert.equal(r.memoSrp,11999);
 assert.deepEqual(r.installments.map(t=>t.amount),[7561,7811,8077,8670,9356]); assert.ok(r.remarks.startsWith("FREE")); assert.deepEqual(r.warnings,[]);
});
test("headerless continuation page preserves complete grid",()=>{
 const rows=parse([...gadgetHeader,...gadgetRow],gadgetRow);
 assert.equal(rows.length,2); assert.equal(rows[1].tagPrice,3933); assert.deepEqual(rows[1].warnings,[]);
});
test("missing installment amount fails closed rather than shifting prices",()=>{
 const [r]=parse([...applianceHeader,...applianceRow.filter(i=>i.text!=="7,811")]);
 assert.ok(r.warnings.some(w=>w.includes("eight printed columns")));
});

test("compact printed period is validated without guessing dates",()=>{
 const doc=text=>({pages:[{items:[{text}]}]});
 assert.deepEqual(compactPromotionPeriod(doc("Period Covered: DECEMBER 10-14, 2026")),{validFrom:"2026-12-10",validTo:"2026-12-14"});
 assert.deepEqual(compactPromotionPeriod(doc("Period Covered: FEBRUARY 28-31, 2026")),{validFrom:"",validTo:""});
 assert.deepEqual(compactPromotionPeriod(doc("Period Covered: DECEMBER 10-14, 2026 Period Covered: DECEMBER 15-17, 2026")),{validFrom:"",validTo:""});
});
