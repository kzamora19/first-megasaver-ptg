import * as XLSX from "xlsx";
import { positionedPromotionRows, compactPromotionPeriod } from "./promotion-pdf-layout.mjs";

type PdfDocument = Parameters<typeof positionedPromotionRows>[0];
type PdfRow = ReturnType<typeof positionedPromotionRows>[number];
type Dates = { validFrom: string; validTo: string };
export type PromotionMemoFile = Dates & { id: string; digest: string; name: string; memoNumber: string; memoNumberSource: "printed" | "filename" | "unknown"; suggestedCampaign: string; rows: number; notes: number; state: "read" | "duplicate" | "reference" | "failed" | "empty"; issue?: string };
export type PromotionPdfOffer = PdfRow & Dates & {
  id: string; fileDigest: string; printedMemoNumber?: string; memoSrp: number | null; cashPayment: number | null; tagPrice: number | null;
};

export async function readPromotionPdfs(files: File[]) {
  const inspectorUrl = "/branchline/import-engine/promotion-pdf.mjs";
  const readerRoot = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/";
  const readerUrl = readerRoot + "pdf.mjs";
  const [inspector, pdfjs] = await Promise.all([
    import(/* webpackIgnore: true */ /* turbopackIgnore: true */ inspectorUrl),
    import(/* webpackIgnore: true */ /* turbopackIgnore: true */ readerUrl),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = readerRoot + "pdf.worker.mjs";
  return createPromotionWorkbook(files, async file =>
    inspector.inspectPromotionPdf(pdfjs, new Uint8Array(await file.arrayBuffer()), file.name), inspector.promotionPdfPeriod);
}

export async function createPromotionWorkbook(files: File[], inspect: (file: File) => Promise<PdfDocument>,
  readDates: (document: PdfDocument) => Dates = () => ({ validFrom: "", validTo: "" })) {
  const book = XLSX.utils.book_new();
  const index: (string | number)[][] = [["Worksheet", "PDF", "Page", "Offer rows"]];
  const review: (string | number)[][] = [["PDF", "Page", "Barcode", "Issue", "Source text"]];
  const extracted: PromotionPdfOffer[] = [];
  const seen = new Set<string>();
  const memos: PromotionMemoFile[] = [];

  for (const [fileIndex, file] of files.entries()) {
    const memo: PromotionMemoFile = { id: String(fileIndex), digest: "", name: file.name, memoNumber: "", memoNumberSource: "unknown", suggestedCampaign: "", rows: 0, notes: 0, validFrom: "", validTo: "", state: "failed" };
    memos.push(memo);
    const firstReview = review.length;
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const fileDigest = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
      memo.digest = fileDigest;
      if (seen.has(fileDigest)) {
        const original = memos.find(item => item !== memo && item.digest === fileDigest);
        if (original) Object.assign(memo, { memoNumber: original.memoNumber, memoNumberSource: original.memoNumberSource, suggestedCampaign: original.suggestedCampaign, validFrom: original.validFrom, validTo: original.validTo });
        memo.state = "duplicate";
        memo.issue = "Identical PDF already included in this upload.";
        continue;
      }
      const document = await inspect(file);
      const sourceText = document.pages.slice(0, 2).flatMap((page: {items: {text: string}[]}) => page.items.map(item => item.text)).join(" ").replace(/\s+/g, " ").trim();
      const printed = sourceText.match(/\bmemo\s*(?:no\.?|number)\s*[:#.]?\s*((?:MKGT|MKTG)\s*[-–]\s*\d+|SP\s*[-–]?\s*\d+|\d{6,12})\b/i)?.[1];
      const filename = file.name.match(/\b((?:MKGT|MKTG)[-– ]\d+|SP[-– ]?\d+|\d{6,12})(?=\b)/i)?.[1];
      memo.memoNumber = (printed || filename || "").replace(/\s*[-– ]\s*/g, "-").toUpperCase();
      memo.memoNumberSource = printed ? "printed" : filename ? "filename" : "unknown";
      const subject = sourceText.match(/\bSUBJECT\s*:\s*(.{3,100}?)(?=\s+(?:TO|FROM|MEMO\s+NO|DATE)\s*:)/i)?.[1];
      const header = sourceText.match(/\b(?:SPECIAL\s+MARKETING|MARKETING\s+SPECIAL)\s+MEMO\s+(.{3,80}?)(?=\s+Period\s+Covered\s*:)/i)?.[1];
      const candidate = (header || subject || "").replace(/\s*[-–—]\s*\d{1,2}(?:\s*[-–—]\s*\d{1,2})+(?:,?\s+20\d{2})?\s*$/, "").trim().toUpperCase();
      if (candidate && candidate.length <= 80 && !/\b(?:MEMO NO|BARCODE|SUBDEALER|PERIOD COVERED)\b/.test(candidate)) memo.suggestedCampaign = candidate;
      const offers = positionedPromotionRows(document);
      // A single-brand memo may split the last letter of a wrapped brand
      // onto the next page. Use the explicit brand-sale heading only when
      // another extracted row confirms that same full brand.
      const printedBrand = sourceText.match(/\bMEGA\s+BRAND\s+SALE\s*:\s*([A-Z0-9][A-Z0-9 -]*?)(?=\s+Period\s+Covered\s*:)/i)?.[1]?.trim();
      const compactBrand = (value: string) => value.replace(/\s+/g,"").toUpperCase();
      if (printedBrand && offers.some(offer => compactBrand(offer.brand) === compactBrand(printedBrand))) {
        for (const offer of offers) {
          const fragment = compactBrand(offer.brand), full = compactBrand(printedBrand);
          if (fragment.length >= 3 && (fragment === full || (fragment.length === full.length - 1 && full.startsWith(fragment)))) {
            offer.brand = printedBrand.toUpperCase();
          }
        }
      }
      const isReference = !offers.length && Boolean(subject) && /\bMARKETING DEPARTMENT\b/i.test(sourceText) && /\bCAMPAIGN MECHANICS\b/i.test(sourceText);
      memo.state = offers.length ? "read" : isReference ? "reference" : "empty";
      memo.rows = offers.length;
      if (!offers.length) memo.issue = isReference ? "Campaign guidelines; no price rows to import." : "No recognized product rows. Review this PDF.";
      const tables = new Map<string, PdfRow[]>();
      for (const offer of offers) {
        const key = JSON.stringify([offer.sourcePage, offer.section, offer.printedColumns]);
        const group = tables.get(key) ?? [];
        group.push(offer);
        tables.set(key, group);
        for (const warning of offer.warnings) review.push([file.name, offer.sourcePage, offer.barcode, warning, offer.sourceExcerpt]);
      }
      for (const page of document.pages) {
        if (!isReference && !offers.some(offer => offer.sourcePage === page.number)) {
          review.push([file.name, page.number, "", "No product rows aligned with recognized headers.", ""]);
        }
      }
      let tableNumber = 0;
      for (const rows of tables.values()) {
        const first = rows[0];
        const columns = first.printedColumns;
        const sheetName = `PDF ${fileIndex + 1} p${first.sourcePage} t${++tableNumber}`;
        const values = [columns.map(column => column.label), ...rows.map(offer => columns.map(column =>
          column.key === "barcode" ? offer.barcode : offer.sourceColumns[column.key] ?? ""))];
        const sheet = XLSX.utils.aoa_to_sheet(values);
        sheet["!cols"] = columns.map(column => ({ wch: column.key === "description" ? 55 : Math.max(16, column.label.length + 2) }));
        XLSX.utils.book_append_sheet(book, sheet, sheetName);
        index.push([sheetName, file.name, first.sourcePage, rows.length]);
      }
      const explicitDates = readDates(document);
      const dates = explicitDates.validFrom || explicitDates.validTo ? explicitDates : compactPromotionPeriod(document);
      Object.assign(memo, dates);
      extracted.push(...offers.map((offer, index) => ({ ...offer, ...dates, fileDigest, printedMemoNumber: memo.memoNumberSource === "printed" ? memo.memoNumber : "", id: fileDigest + "-" + index } as PromotionPdfOffer)));
      seen.add(fileDigest);
    } catch (error) {
      memo.state = "failed";
      memo.issue = error instanceof Error ? error.message : "Unable to read this PDF.";
      review.push([file.name, "", "", memo.issue, ""]);
    } finally { memo.notes = review.length - firstReview; }
  }

  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(index), "Source index");
  if (review.length > 1) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(review), "Review");
  return { book, memos, offers: extracted, offerCount: extracted.length, reviewCount: review.length - 1 };
}

export function downloadPromotionWorkbook(book: XLSX.WorkBook) {
  XLSX.writeFile(book, "Branchline Promotion PDFs.xlsx");
}

export function downloadPromotionImportReport(summary: (string | number)[][], destinations: (string | number)[][], exceptions: (string | number)[][]) {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of [["Memo summary",summary],["Destination results",destinations],["Review exceptions",exceptions]] as const) {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = rows[0].map((_, index) => ({ wch: Math.min(70, Math.max(16, ...rows.map(row => String(row[index] ?? "").length + 2))) }));
    XLSX.utils.book_append_sheet(book,sheet,name);
  }
  XLSX.writeFile(book,"Promotion PDF import results.xlsx");
}
