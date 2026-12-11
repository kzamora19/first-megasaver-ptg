import { matchPromotionComponents } from "./promotion-pdf-matching.mjs";
import type { BatchJob, Branch } from "./batch-import";
import type { PromotionPdfOffer } from "./promotion-pdf-workbook";

export type CatalogProduct = { branch_id: string; barcode: string; brand: string; model_description: string; srp: number | null };
export type SavedPromotion = { branch_id: string; barcode: string; source_name: string; source_page: number; source_excerpt: string; valid_from?: string | null; valid_to?: string | null; memo_srp?: number | null; tag_price?: number | null; description?: string; price_conflict?: boolean; components?: unknown };
export type PromotionComponent = { id: string; barcode: string; quantity: number; free: boolean };
type Selection = { sales: boolean; ptg: boolean; start: string; end: string; barcode?: string; campaign?: string; campaignOverrides?: Record<string, string>; allowMemoSrpFallback?: boolean };
type Exception = { fileDigest: string; destination: string; barcode: string; description: string; file: string; page: number; reason: string };
type BranchCoverage = { branch: string; total: number; alreadyPresent: number; ready: number; needsReview: number };
const code = (value: string) => {
  const text = String(value ?? "").trim();
  return /^\d{1,7}$/.test(text) ? text.padStart(8, "0") : text;
};
const words = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
const sourceKey = (branch: string, barcode: string, file: string, page: number, excerpt: string) =>
  JSON.stringify([branch, code(barcode), file, page, excerpt]);

function printedBundleParts(description: string, knownBrands: string[]) {
  if (!/^BUNDLE\s/i.test(description)) return null;
  const parts = description.replace(/^BUNDLE\s+/i, "").toUpperCase().split("+").map(part => part.trim());
  if (parts.length < 2) return null;
  const parsed = parts.map(part => {
    const brand = knownBrands.find(name => part.startsWith(name + " ")) ?? "";
    const model = part.slice(brand.length).trim();
    return { brand, model };
  });
  return parsed.every(({model}) => /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(model) && /[A-Z]/.test(model) && /\d/.test(model))
    ? parsed : null;
}

function offerBrand(offer: PromotionPdfOffer, catalog: CatalogProduct[], brands: string[]) {
  if (offer.brand) {
    // Wrapped PDF cells can split one brand into two lines. Resolve only a unique
    // compact match against known brands; keep the source excerpt unchanged.
    const compact = words(offer.brand).replace(/ /g, "");
    const names = [...new Set([...brands, ...catalog.map(product => product.brand)]
      .filter(Boolean).map(brand => brand.trim().toUpperCase()))];
    const exact = names.filter(brand => words(brand) === words(offer.brand));
    if (exact.length === 1) return exact[0];
    const joined = names.filter(brand => words(brand).replace(/ /g, "") === compact);
    return joined.length === 1 ? joined[0] : offer.brand;
  }
  const sameBarcode = [...new Set(catalog.filter(product => code(product.barcode) === code(offer.barcode))
    .map(product => product.brand).filter(brand => brand && !/^unclassified$/i.test(brand)))];
  if (sameBarcode.length === 1) return sameBarcode[0];
  const description = " " + words(offer.description) + " ";
  const named = brands.filter(brand => description.includes(" " + words(brand) + " "));
  const distinct = named.filter(brand => !named.some(other => other !== brand && words(other).includes(words(brand))));
  return distinct.length > 1 ? "MULTI-BRAND" : distinct[0] || "Unclassified";
}

export function competingPromotionPrices(offers: PromotionPdfOffer[]) {
  const byBarcode = new Map<string, PromotionPdfOffer[]>();
  for (const row of offers) {
    const barcode = code(row.barcode);
    const group = byBarcode.get(barcode) ?? [];
    group.push(row);
    byBarcode.set(barcode, group);
  }
  return [...byBarcode].filter(([, rows]) =>
    new Set(rows.map(row => row.tagPrice ?? row.cashPayment)).size > 1);
}

export async function planPromotionPdfImport(offers: PromotionPdfOffer[], selection: Selection,
  branches: Branch[], catalog: CatalogProduct[], brands: string[], saved: SavedPromotion[] = []) {
  const jobs: BatchJob[] = [];
  const exceptions: Exception[] = [];
  const coverage: BranchCoverage[] = [];
  const alreadySavedByMemo: { fileDigest: string; destination: string; count: number }[] = [];
  const campaignFor = (row: PromotionPdfOffer) => (selection.campaignOverrides?.[row.fileDigest] ?? selection.campaign ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  if (offers.some(row => campaignFor(row).length > 80 || campaignFor(row) === "SUBDEALER")) throw new Error("Use a valid promotion name (up to 80 characters, not SUBDEALER).");
  const addException = (destination: string, offer: PromotionPdfOffer, reason: string) =>
    exceptions.push({ fileDigest: offer.fileDigest, destination, barcode: code(offer.barcode), description: offer.description,
      file: offer.sourceName, page: offer.sourcePage, reason });
  const requestedBarcode = code(selection.barcode?.trim() ?? "").toUpperCase();
  const unique = new Map<string, PromotionPdfOffer>();
  for (const row of offers) {
    if (requestedBarcode && code(row.barcode).toUpperCase() !== requestedBarcode) continue;
    const key = JSON.stringify([row.fileDigest, code(row.barcode), row.sourceExcerpt]);
    if (!unique.has(key)) unique.set(key, { ...row, validFrom: row.validFrom || selection.start, validTo: row.validTo || selection.end });
  }
  if (requestedBarcode && !unique.size) throw new Error("No selected PDF offer matches barcode " + requestedBarcode + ".");
  const rows: PromotionPdfOffer[] = [];
  const equivalents = new Map<PromotionPdfOffer, PromotionPdfOffer[]>();
  const knownBrands = [...new Set([...brands, ...catalog.map(product => product.brand)]
    .filter(Boolean).map(brand => brand.trim().toUpperCase()))].sort((a, b) => b.length - a.length);
  const printedGroups = new Map<string, { row: PromotionPdfOffer; parts: NonNullable<ReturnType<typeof printedBundleParts>> }[]>();
  for (const row of unique.values()) {
    const parts = row.warnings.length ? null : printedBundleParts(row.description, knownBrands);
    if (parts) {
      const key = JSON.stringify([row.fileDigest, row.sourcePage, code(row.barcode), row.validFrom, row.validTo,
        words(row.category), words(row.remarks), row.memoSrp, row.cashPayment, row.tagPrice,
        row.installments.map(term => [term.months, term.amount, term.basis]), parts.map(part => part.model)]);
      const group = printedGroups.get(key) ?? [];
      const prior = group.find(item => item.parts.every((part, index) =>
        !part.brand || !parts[index].brand || part.brand === parts[index].brand));
      if (prior) {
        equivalents.get(prior.row)!.push(row);
        // Preserve explicit brand evidence when comparing another repeated row.
        prior.parts = prior.parts.map((part, index) => part.brand ? part : parts[index]);
        continue;
      }
      group.push({ row, parts });
      printedGroups.set(key, group);
    }
    equivalents.set(row, [row]);
    rows.push(row);
  }
  const savedByKey = new Map(saved.map(row => [sourceKey(row.branch_id, row.barcode, row.source_name, row.source_page, row.source_excerpt), row]));
  // JSONB does not preserve object key order. Compare the component fields rather
  // than relying on JSON.stringify of raw database objects.
  const sameComponents = (previous: unknown, next: PromotionComponent[]) => Array.isArray(previous) &&
    previous.length === next.length && next.every((part,index) => {
      const saved = previous[index];
      return saved && saved.id === part.id && saved.barcode === part.barcode &&
        saved.quantity === part.quantity && saved.free === part.free;
    });
  const selectedCodes = new Set(rows.map(row => code(row.barcode)).filter(Boolean));
  let alreadySaved = 0;
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const issue = (row: PromotionPdfOffer) => [
    ...row.warnings,
    ...(!row.validFrom ? ["Confirm the offer start date."] : !validDate(row.validFrom) ? ["Invalid offer start date."] : []),
    ...(!row.validTo ? ["Confirm the offer end date."] : !validDate(row.validTo) ? ["Invalid offer end date."] : []),
    ...(row.validFrom && row.validTo && row.validTo < row.validFrom ? ["The offer end date is earlier than its start date."] : []),
    ...(!row.description?.trim() ? ["Missing product description."] : []),
    ...(!code(row.barcode) ? ["Missing barcode."] : []),
    ...([row.memoSrp, row.cashPayment, row.tagPrice, ...row.installments.map(term => term.amount)]
      .some(value => value != null && (!Number.isFinite(value) || value < 0 || value > 9999999999.99 || Math.abs(value - Math.round(value * 100) / 100) > 1e-8)) ? ["Invalid printed price."] : []),
    ...(!(row.tagPrice != null && row.tagPrice > 0) ? ["Confirm the Tag This price; a cash-only price must not be substituted automatically."] : []),
  ].join(" ");

  if (selection.ptg) {
    const memoGroups = new Map<string, { file: string; fileDigest: string; campaign: string; memoNumber: string; period: string; products: Record<string, unknown>[] }>();
    for (const row of rows) {
      const brand = offerBrand(row, catalog, brands);
      const reason = issue(row) || (row.tagPrice == null && row.cashPayment == null ? "This offer has installment terms only. PTG needs a tag or cash amount."
        : row.description.length > 240 ? "PTG needs a description of 240 characters or fewer." : "");
      if (reason) { addException("PTG", row, reason); continue; }
      const period = row.validFrom ? row.validFrom + " to " + row.validTo : "Until " + row.validTo;
      const key = row.fileDigest + "|" + period;
      const group = memoGroups.get(key) ?? { file: row.sourceName, fileDigest: row.fileDigest, campaign: campaignFor(row), memoNumber: row.printedMemoNumber || "", period, products: [] as Record<string, unknown>[] };
      const installments = Object.fromEntries(row.installments.map(term =>
        ["months_" + term.months, term.basis === "monthly" ? Math.round(term.amount * term.months * 100) / 100 : term.amount]));
      group.products.push({
        brand, category: row.category, barcode: code(row.barcode), model: row.description,
        remarks: row.remarks || row.category, period, source_file: row.sourceName,
        srp: row.memoSrp ?? 0, cash_payment: row.cashPayment ?? 0,
        tag_this: row.tagPrice, ...installments,
        eligible_for_price_tag: true, price_tag_status: "ELIGIBLE",
      });
      memoGroups.set(key, group);
    }
    for (const [key, group] of memoGroups) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
      const memoId = "PDF-" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      jobs.push({
        key: memoId, label: group.products.length + " promo offers · " + group.file,
        scope: "PTG shared offers · " + group.period, target: "ptg", state: "pending",
        promotion: { fileDigest: group.fileDigest, sourceFile: group.file, campaign: group.campaign, memoNumber: group.memoNumber },
        ptg: { functionName: "ptg-memos", body: { action: "import", memoId, period: group.period,
          memoType: "MEMO_LIST", sourceFile: group.file, duplicateAction: "SKIP", campaign: group.campaign, printedMemoNumber: group.memoNumber, products: group.products } },
      });
    }
  }

  if (selection.sales) for (const branch of branches) {
    const available = catalog.filter(product => product.branch_id === branch.id);
    const alreadyPresent = new Set<string>();
    const approved = [];
    for (const item of matchPromotionComponents(rows, available, selection.allowMemoSrpFallback === true)) {
      const row = item.row as PromotionPdfOffer;
      const reason = [issue(row), ...item.reasons].filter(Boolean).join(" ");
      if (reason) { addException("Sales Tracker · " + branch.name, row, reason); continue; }
      const description = [row.description, row.remarks].filter(Boolean).join(" · ");
      const prior = equivalents.get(row)!.map(source => savedByKey.get(sourceKey(branch.id, source.barcode, source.sourceName, source.sourcePage, source.sourceExcerpt))).find(previous =>
        previous && previous.valid_from === row.validFrom && previous.valid_to === row.validTo &&
        previous.memo_srp === row.memoSrp && previous.tag_price === row.tagPrice && previous.description === description &&
        previous.price_conflict === false && sameComponents(previous.components,item.components));
      // Named imports must go through the destination so campaign metadata can be confirmed.
      if (prior && !campaignFor(row) && !row.printedMemoNumber) {
        alreadyPresent.add(item.code);
        alreadySaved++;
        const dest = "Sales Tracker · " + branch.name;
        const savedMemo = alreadySavedByMemo.find(entry => entry.fileDigest === row.fileDigest && entry.destination === dest);
        if (savedMemo) savedMemo.count++;
        else alreadySavedByMemo.push({ fileDigest: row.fileDigest, destination: dest, count: 1 });
        continue;
      }
      approved.push({
        fileDigest: row.fileDigest, campaign: campaignFor(row), memoNumber: row.printedMemoNumber || "",
        p_barcode: item.code, p_description: description,
        p_valid_from: row.validFrom || null, p_valid_to: row.validTo, p_price_conflict: false,
        p_source_name: row.sourceName, p_source_page: row.sourcePage, p_source_excerpt: row.sourceExcerpt,
        p_components: item.components, p_memo_srp: row.memoSrp, p_tag_price: row.tagPrice,
      });
    }
    const ready = new Set(approved.map(offer => offer.p_barcode));
    // A barcode with a pending distinct offer is not fully confirmed yet.
    for (const barcode of ready) alreadyPresent.delete(barcode);
    const reviewedCodes = new Set([...alreadyPresent,...ready]);
    coverage.push({ branch: branch.name, total: selectedCodes.size, alreadyPresent: alreadyPresent.size,
      ready: ready.size, needsReview: [...selectedCodes].filter(barcode => !reviewedCodes.has(barcode)).length });
    const byMemo = new Map<string, typeof approved>();
    for (const offer of approved) {
      const group = byMemo.get(offer.fileDigest) ?? [];
      group.push(offer);
      byMemo.set(offer.fileDigest, group);
    }
    for (const [fileDigest, offers] of byMemo) for (let index = 0; index < offers.length; index += 500) {
      const group = offers.slice(index, index + 500);
      const first = group[0];
      const payload = group.map(({fileDigest: _digest, campaign: _campaign, memoNumber: _memo, ...offer}) => offer);
      jobs.push({ key: branch.id + "-" + fileDigest + "-" + index, label: group.length + " promo offers · " + first.p_source_name, scope: "Sales Tracker · " + branch.name,
        target: "sales", state: "pending", promotion: { fileDigest, sourceFile: first.p_source_name, campaign: first.campaign, memoNumber: first.memoNumber }, sales: {
          label: branch.name, rpc: "import_named_source_priced_promotions", status: "pending",
          params: { p_branch: branch.id, p_offers: payload, p_campaign: first.campaign, p_memo_number: first.memoNumber, p_file_digest: fileDigest },
        } });
    }
  }
  return { jobs, exceptions, coverage, alreadySaved, alreadySavedByMemo, repeatedRows: unique.size - rows.length };
}
