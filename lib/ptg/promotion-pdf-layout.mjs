// Extract values by their PDF page positions, preserving the printed header order.
const COLUMN_NAMES = [
  ["barcode", /^(?:bar\s*code|item\s*code)$/i], ["brand", /^brand$/i], ["category", /^category$/i],
  ["description", /^(?:model|description|item name)$/i], ["remarks", /^rema(?:rks|krs)$/i],
  ["componentBarcodes", /^component barcodes$/i],
  ["memoSrp", /^srp$/i], ["cashPayment", /^cash payment(?: only)?$/i],
  ["tagPrice", /^(?:cash\s*\/\s*)?tag(?:\s*this)?$|^now\s+price$/i],
  ...[6, 9, 12, 18, 24].map(months => ["months" + months, new RegExp("^" + months + "\\s*(?:mos?\\.?|months?)(?:\\s+0%)?$", "i")]),
];
const center = item => item.transform[4] + (Number.isFinite(item.width) ? item.width / 2 : 0);
const lineText = items => items.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4])
  .map(item => item.text.trim()).join(" ").replace(/\s+/g, " ").trim();

function columnHeaders(items) {
  // Split only this explicitly printed adjacent header pair, not product data.
  items = items.flatMap(item => {
    if (!/^BARCODE\s+MODEL$/i.test(item.text.trim()) || !(item.width > 0)) return [item];
    const barcodeWidth = item.width * 7 / 12;
    const modelTransform = [...item.transform]; modelTransform[4] += barcodeWidth;
    return [{...item,text:"BARCODE",width:barcodeWidth},{...item,text:"MODEL",width:item.width-barcodeWidth,transform:modelTransform}];
  });
  const matches = COLUMN_NAMES.flatMap(([key, pattern]) =>
    items.filter(item => pattern.test(item.text.trim().replace(/\s+/g," "))).map(item => ({ key, item, x: center(item) })));
  // PDF text engines can emit the stacked Payday headers as separate text items.
  // Require the matching adjacent words; do not treat an isolated CASH as a price column.
  for (const item of items) {
    const text = item.text.trim();
    const y = item.transform[5];
    const x = center(item);
    const aligned = (pattern, min, max) => items.some(part =>
      pattern.test(part.text.trim()) && Math.abs(center(part) - x) <= 12 &&
      y - part.transform[5] >= min && y - part.transform[5] <= max);
    if (/^CASH$/i.test(text) && aligned(/^PAYMENT$/i, 2, 12) && aligned(/^ONLY$/i, 5, 20) &&
        !matches.some(header => header.key === "cashPayment" && Math.abs(header.x - x) <= 12 &&
          Math.abs(header.item.transform[5] - y) <= 18)) {
      matches.push({ key: "cashPayment", item: { ...item, text: "CASH PAYMENT" }, x });
    }
    // Some narrow printed cells wrap the heading itself, not just the value.
    for (const [key, first, last] of [["brand",/^BRA$/i,/^ND$/i],["category",/^CATEGOR$/i,/^Y$/i]]) {
      if (first.test(text) && aligned(last,2,15) &&
          !matches.some(h=>h.key===key&&Math.abs(h.x-x)<=12&&Math.abs(h.item.transform[5]-y)<=15)) {
        matches.push({key,item:{...item,text:key.toUpperCase()},x});
      }
    }
    if (/^BARCOD$/i.test(text) && aligned(/^E$/i, 2, 15)) {
      matches.push({ key: "barcode", item: { ...item, text: "BARCODE" }, x });
    }
  }
  // A later MODEL column can contain a short code while DESCRIPTION contains the complete product name.
  const descriptions = matches.filter(header => header.key === "description");
  if (descriptions.some(header => /^description$/i.test(header.item.text))) {
    for (const header of descriptions) if (/^model$/i.test(header.item.text)) header.key = "model";
  }
  return matches;
}

function sourceAmount(raw) {
  const compact = raw.replace(/[₱,\s]/g, "");
  if (!compact || /^[-–—]$/.test(compact)) return null;
  const match = compact.match(/^(\d+(?:\.\d{1,2})?)(\/MO\.?)?$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount <= 9999999999.99 ? { amount, monthly: Boolean(match[2]) } : null;
}

export function positionedPromotionRows(document) {
  if (!document || !Array.isArray(document.pages) || typeof document.sourceName !== "string") {
    throw new Error("Inspect a promotion PDF before finding its product rows.");
  }
  const rows = [];
  let previousHeaders = [];
  for (const page of document.pages) {
    if (!Array.isArray(page.items) || !Number.isInteger(page.number)) throw new Error("The inspected PDF page is invalid.");
    if (page.items.some(item => !Array.isArray(item.transform) || item.transform.length !== 6 || !item.transform.every(Number.isFinite))) {
      throw new Error(`Page ${page.number} has invalid text positions.`);
    }
    const recognized = columnHeaders(page.items);
    const barcodeHeadersOnPage = recognized.filter(header => header.key === "barcode");
    const layoutByBarcode = new Map(barcodeHeadersOnPage.map(barcode => {
      const y = barcode.item.transform[5];
      const nearby = recognized.filter(header => Math.abs(header.item.transform[5] - y) <= 18);
      // Require the complete explicit printed price header sequence regardless
      // of whether Tag This shares the barcode line or appears below it.
      const headerBand = recognized.filter(h => h.item.transform[5] >= y - 40 && h.item.transform[5] <= y + 85);
      const fullKeys = ["memoSrp","cashPayment","tagPrice","months6","months9","months12","months18","months24","remarks"];
      const full = fullKeys.map(key => headerBand.filter(h=>h.key===key));
      const cardHeader = page.items.some(item=>/^CARD\s*\/\s*DEFERRED$/i.test(item.text.trim()) && item.transform[5] >= y && item.transform[5] <= y + 85);
      if (cardHeader && full.every(group=>group.length===1)) {
        const priceGrid=full.map(group=>group[0]);
        if(priceGrid.every((h,i)=>i===0||h.x>priceGrid[i-1].x) &&
            nearby.some(h=>h.key==="description"&&h.x<priceGrid[0].x)) {
          const complete = priceGrid.map(h=>h.key==="tagPrice"?{...h,completePriceGrid:true}:h);
          // The BRAND heading can be below the barcode and aligned with Tag This.
          // Include only unambiguous identity headings to the left of the barcode.
          const identity = ["brand","category"].flatMap(key=>{
            const candidates=headerBand.filter(h=>h.key===key&&h.x<barcode.x);
            return candidates.length===1?candidates:[];
          });
          return [barcode,[...nearby.filter(h=>!fullKeys.includes(h.key)&&!identity.some(i=>i.key===h.key)),...identity,...complete]];
        }
      }
      // These memos print the installment terms and Remarks above the primary
      // headings, with Tag This on its own line below.
      const installments = recognized.filter(header => header.key.startsWith("months") &&
        header.item.transform[5] > y + 18 && header.item.transform[5] <= y + 58);
      const tag = recognized.find(header => header.key === "tagPrice" &&
        header.item.transform[5] < y - 18 && header.item.transform[5] >= y - 34);
      const cash = nearby.find(header => header.key === "cashPayment");
      const layered = tag && cash && installments.length >= 3 && page.items.some(item =>
        /^H\.C\s*\/\s*CARD$/i.test(item.text.trim()) && Math.abs(item.transform[5] - y) <= 10);
      if (!layered) {
        // A repeated header can straddle a page break. Only inherit a matching
        // preceding layered layout when the cash/tag and barcode anchors agree.
        const prior = previousHeaders.filter(h => h.key.startsWith("months") || h.key === "remarks");
        const priorBarcode = previousHeaders.find(h => h.key === "barcode");
        const priorTag = previousHeaders.find(h => h.key === "tagPrice");
        const priorCash = previousHeaders.find(h => h.key === "cashPayment");
        if (tag && cash && priorBarcode && priorTag && priorCash && prior.filter(h => h.key.startsWith("months")).length >= 3 &&
            Math.abs(priorBarcode.x - barcode.x) <= 3 && Math.abs(priorTag.x - tag.x) <= 3 && Math.abs(priorCash.x - cash.x) <= 3) {
          const inherited = prior.map(h => ({ ...h, item: { ...h.item, transform: h.item.transform.map((v,i) => i === 5 ? y + 25 : v) } }));
          return [barcode, [...nearby.filter(h => h !== cash), {...cash,item:{...cash.item,text:"CASH PAYMENT ONLY"}}, tag, ...inherited]];
        }
        return [barcode, nearby];
      }
      const remarks = recognized.find(header => header.key === "remarks" &&
        header.item.transform[5] > y + 18 && header.item.transform[5] <= y + 62);
      const cashOnly = { ...cash, item: { ...cash.item, text: "CASH PAYMENT ONLY" } };
      return [barcode, [...nearby.filter(header => header !== cash), cashOnly, tag, ...installments, ...(remarks ? [remarks] : [])]];
    }));
    const headers = [...new Set([...layoutByBarcode.values()].flat())];
    const available = headers.length ? headers : previousHeaders;
    const barcodeHeaders = available.filter(header => header.key === "barcode");
    // Reuse the previous layout above the first new header on a continuation page.
    const previousBarcode = headers.length && previousHeaders.find(h => h.key === "barcode");
    const firstHeaderY = headers.length ? Math.max(...headers.map(h => h.item.transform[5])) : Infinity;
    const canContinue = previousBarcode && barcodeHeaders.some(h => Math.abs(h.x - previousBarcode.x) <= 3);
    const beforeNewHeader = item => canContinue && item.transform[5] > firstHeaderY + 3 && Math.abs(center(item) - previousBarcode.x) <= 22;
    if (!barcodeHeaders.length) continue;
    let continuationLayout = headers;
    const codes = page.items.filter(item => /^\d{4,8}$/.test(item.text.trim()) &&
      (beforeNewHeader(item) || barcodeHeaders.some(header => Math.abs(center(item) - header.x) <= 22 &&
        (!headers.length || item.transform[5] < header.item.transform[5] - 3))))
      .sort((a, b) => b.transform[5] - a.transform[5]);
    for (const code of codes) {
      const y = code.transform[5];
      const continued = beforeNewHeader(code);
      const section = continued ? previousBarcode : barcodeHeaders.filter(header => Math.abs(center(code) - header.x) <= 22 &&
        (!headers.length || header.item.transform[5] > y + 2))
        .sort((a, b) => a.item.transform[5] - b.item.transform[5])[0];
      if (!section) continue;
      const sectionHeaders = continued ? previousHeaders : (layoutByBarcode.get(section) ?? available);
      const columns = new Map();
      for (const header of sectionHeaders.sort((a, b) => a.item.transform[5] - b.item.transform[5])) {
        if (!columns.has(header.key)) columns.set(header.key, header);
      }
      if (headers.length && !continued && !columns.get("tagPrice")?.completePriceGrid) {
        for (const item of page.items) {
          const x = center(item);
          if (Math.abs(item.transform[5] - section.item.transform[5]) > 2 ||
              !/[A-Za-z]/.test(item.text) || [...columns.values()].some(header => Math.abs(header.x - x) <= 12)) continue;
          const key = `printed-${x}`;
          columns.set(key, { key, item, x });
        }
      }
      const anchors = [...columns.values()].sort((a, b) => a.x - b.x);
      if (barcodeHeadersOnPage.length === 1 && !continued) continuationLayout = anchors;
      const cells = {};
      const rowItems = [];
      for (const item of page.items) {
        if (continued && item.transform[5] <= firstHeaderY + 3) continue;
        if (!continued && headers.length && item.transform[5] >= Math.min(...anchors.map(header => header.item.transform[5])) - 1) continue;
        if (Math.abs(item.transform[5] - y) > Math.max(2, (code.height || 7) * 1.5)) continue;
        const nearestRow = codes.reduce((nearest, row) =>
          Math.abs(row.transform[5] - item.transform[5]) < Math.abs(nearest.transform[5] - item.transform[5]) ? row : nearest, code);
        if (nearestRow !== code) continue;
        rowItems.push(item);
      }
      const gridKeys=["memoSrp","cashPayment","tagPrice","months6","months9","months12","months18","months24"];
      const grid=gridKeys.map(key=>columns.get(key));
      const completeGrid=columns.get("tagPrice")?.completePriceGrid===true &&
        grid.every(Boolean) && columns.has("remarks") && columns.has("description");
      const assigned=new Map();
      let gridWarning="";
      if(completeGrid) {
        const lower=(columns.get("description").x+grid[0].x)/2;
        const upper=(grid[7].x+columns.get("remarks").x)/2;
        const amounts=rowItems.filter(item=>item!==code&&center(item)>lower&&center(item)<upper&&
          /^(?:₱\s*)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:\s*\/MO\.?)?$/i.test(item.text.trim()) &&
          sourceAmount(item.text.trim())!==null).sort((a,b)=>center(a)-center(b));
        // Do not infer a missing or ambiguous price column.
        const aligned=amounts.length===grid.length&&amounts.every((item,i)=>{
          const left=i?grid[i-1].x:lower;
          const right=i+1<grid.length?grid[i+1].x:upper;
          return center(item)>left&&center(item)<right;
        });
        if(aligned) amounts.forEach((item,i)=>assigned.set(item,gridKeys[i]));
        else {
          // Preserve the legacy sparse-row case: an explicitly blank Tag This
          // cell is not a shifted price. Match the other seven prices to their
          // individual nearest anchors; the planner still rejects a null tag.
          const nearestKeys=amounts.map(item=>grid.reduce((nearest,h)=>
            Math.abs(h.x-center(item))<Math.abs(nearest.x-center(item))?h:nearest).key);
          const sparseKeys=gridKeys.filter(key=>key!=="tagPrice");
          const blankTag=amounts.length===sparseKeys.length&&nearestKeys.every((key,i)=>key===sparseKeys[i])&&
            !rowItems.some(item=>grid.reduce((nearest,h)=>Math.abs(h.x-center(item))<Math.abs(nearest.x-center(item))?h:nearest).key==="tagPrice"&&
              center(item)>lower&&center(item)<upper&&!/^[-–—]$/.test(item.text.trim()));
          if(blankTag) amounts.forEach((item,i)=>assigned.set(item,sparseKeys[i]));
          else gridWarning="Complete price grid could not be aligned to all eight printed columns; verify the source amounts.";
        }
      }
      for (const item of rowItems) {
        const key=assigned.get(item);
        if(key){(cells[key]??=[]).push(item);continue;}
        const anchor = anchors.reduce((nearest, header) =>
          Math.abs(header.x - center(item)) < Math.abs(nearest.x - center(item)) ? header : nearest);
        (cells[anchor.key] ??= []).push(item);
      }
      const sourceColumns = Object.fromEntries(Object.entries(cells).map(([key, items]) => [key, lineText(items)]));
      const description = sourceColumns.description || sourceColumns.model || "";
      const warnings = [];
      const prices = {};
      const installments = [];
      for (const key of ["memoSrp", "cashPayment", "tagPrice", "months6", "months9", "months12", "months18", "months24"]) {
        const raw = sourceColumns[key] || "";
        const value = sourceAmount(raw);
        if (raw && !value && !/^[-–—]$/.test(raw)) warnings.push("The printed " + key + " amount needs review: " + raw);
        if (key.startsWith("months")) {
          if (value) installments.push({ months: Number(key.slice(6)), amount: value.amount, basis: value.monthly ? "monthly" : "total", raw });
        } else prices[key] = value?.amount ?? null;
      }
      const excerpt = Object.entries(sourceColumns).map(([key, value]) => key + ": " + value).join(" | ");
      rows.push({
        barcode: code.text.trim(), description, sourceName: document.sourceName,
        sourcePage: page.number, sourceExcerpt: excerpt,
        section: headers.length && !continued ? section.item.transform[5] : null,
        printedColumns: anchors.map(header => ({ key: header.key, label: header.item.text.trim() })),
        brand: sourceColumns.brand || "", category: sourceColumns.category || "",
        remarks: sourceColumns.remarks || "", model: sourceColumns.model || "",
        sourceColumns, installments, ...prices,
        warnings: [
          ...(sourceColumns.barcode !== code.text.trim() ? ["Check the text aligned with the printed barcode."] : []),
          ...(!description ? ["Description was not detected; enter it from the PDF."] : []),
          ...(prices.tagPrice === null && prices.cashPayment === null && !installments.length ? ["No sale price was detected. Check the source page."] : []),
          ...(gridWarning?[gridWarning]:[]),
          ...warnings,
        ],
      });
    }
    if (headers.length) {
      // Reuse a continuation layout only when the preceding page had one section.
      previousHeaders = barcodeHeadersOnPage.length === 1 ? continuationLayout : [];
    }
  }
  return rows;
}

// Accept a same-month compact printed range, e.g. DECEMBER 10-14, 2026.
// Only use it when a unique, valid period is explicitly printed.
export function compactPromotionPeriod(document) {
  const months="january february march april may june july august september october november december".split(" ");
  const text=document.pages.flatMap(page=>page.items.map(item=>item.text)).join(" ").replace(/\s+/g," ");
  const pattern=new RegExp("period\\s+covered\\s*:?\\s*("+months.join("|")+")\\s+(\\d{1,2})\\s*[-–—]\\s*(\\d{1,2}),?\\s+(20\\d{2})\\b","gi");
  const values=new Set();
  for(const match of text.matchAll(pattern)){
    const month=String(months.indexOf(match[1].toLowerCase())+1).padStart(2,"0");
    const from=match[4]+"-"+month+"-"+match[2].padStart(2,"0");
    const to=match[4]+"-"+month+"-"+match[3].padStart(2,"0");
    const valid=value=>{const date=new Date(value+"T00:00:00Z");return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;};
    if(valid(from)&&valid(to)&&from<=to)values.add(from+"/"+to);
    else return {validFrom:"",validTo:""};
  }
  if(values.size!==1)return {validFrom:"",validTo:""};
  const [validFrom,validTo]=[...values][0].split("/");
  return {validFrom,validTo};
}
