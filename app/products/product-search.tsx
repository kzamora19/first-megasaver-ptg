"use client";

import LogoutButton from "@/app/dashboard/logout-button";
import AppDialog from "@/components/app-dialog";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestPtgLogos, usesEdgeAssets } from "@/lib/ptg/edge-assets";
import { invokePtgData, usesEdgeData } from "@/lib/ptg/edge-api";
import { getPtgAppSessionId } from "@/lib/ptg/auth-client";
import { withBasePath } from "@/lib/base-path";
import { checkProductPrice, philippineToday } from "@/lib/ptg/price-validation.mjs";
import { formatPromotionPeriod } from "@/lib/ptg/price-validation.mjs";
import { reviewOfferConflicts, reviewInstallments } from "@/lib/ptg/price-conflicts.mjs";
import { summarizePrintQueue } from "@/lib/ptg/print-queue-checks.mjs";
import { compareInstalledTags,type InstalledTagReview } from "@/lib/ptg/installed-tag-review.mjs";
import DisplayTagTracker, { displayTagTrackingEnabled } from "@/components/display-tag-tracker";
import { visibleOffersForBarcode, memoEntriesForOffer, visibleDailyPriceChanges, collectVisibleOfferPages } from "@/lib/ptg/offer-comparison.mjs";
import { reviewPrintQueue } from "@/lib/ptg/print-preflight.mjs";
import { appendVisibleBrandOffers } from "@/lib/ptg/queue-selection.mjs";
import { groupedPrintPlan, expandedPrintBatch, normalizePrintCopies } from "@/lib/ptg/print-batches.mjs";

type MemoInfo = {
  memo_id: string;
  period: string;
  memo_type: string;
  created_at?: string;
  source_file?: string;
};
export type Product = {
  id: string;
  memo_id: string;
  brand: string;
  category: string;
  barcode: string;
  model: string;
  description: string;
  sub_category: string;
  srp: number;
  cash_payment?: number;
  has_cash_payment?: boolean;
  tag_this: number;
  months_6: number;
  months_9: number;
  months_12: number;
  months_18: number;
  months_24: number;
  remarks: string;
  eligible_for_price_tag?: boolean;
  price_tag_status?: string;
  source_file?: string;
  campaign?: string | null;
  selling_starts_on?: string | null;
  selling_ends_on?: string | null;
  early_print_only?: boolean;
  price_memos: MemoInfo | MemoInfo[] | null;
  unit_only_offer?: Product | null;
  registry_offer_id?: string;
  registry_source_page?: number;
  registry_branch_code?: string;
  registry_payment_profile?: string;
};
type FormatKey = "ONE" | "TWO" | "FOUR" | "SIX" | "AIRCON" | "SMALL_APPS" | "CARAVAN";
type LogoKey = "header" | "promo" | "social" | "appHeader" | `aircon:${string}`;
type LogoMap = Partial<Record<LogoKey, { url: string; originalFileName: string; updatedAt: string }>>;
type BranchStock = { code: string; locationCode?: string | null; name: string; quantity: number | null; serialized: boolean; canViewSerials?: boolean; reportedAt?: string | null };
type StockInfo = { quantity: number; serialized: boolean; scope: string; branches?: BranchStock[] };
type ProductSalesInsights = StockInfo & {
  aggregated: true; source: string; barcode: string;
  stockCoverage?: { trackedBranches: number; linkedBranches: number; complete: boolean; latestReportedOn: string | null };
  recent: { from: string; to: string; units: number; transactions: number; lastSaleDate: string | null };
};
type StockSerial = { serial: string; receivedOn: string | null; branch: string };
type MemoFilter = "all" | "regular" | "promotion" | "regular-workbook" | "kiosk-workbook";
const workbookMemoFormat=(filter:MemoFilter)=>filter==="regular-workbook"?"MEMO_LIST":filter==="kiosk-workbook"?"KIOSK_MEMO_LIST":undefined;

function productSearchKey(query: string, page: number, inStock: boolean, filter: MemoFilter, campaign: string, subdealer: boolean, searchSize = 10) {
  return JSON.stringify([query.trim(), page, inStock, filter, campaign, subdealer, searchSize]);
}

const formats: { key: FormatKey; label: string }[] = [
  { key: "ONE", label: "1 WHOLE" },
  { key: "TWO", label: "1/2" },
  { key: "FOUR", label: "2 X 2" },
  { key: "SIX", label: "2 X 3" },
  { key: "AIRCON", label: "AIRCON" },
  { key: "SMALL_APPS", label: "SMALL APPS" },
  { key: "CARAVAN", label: "CARAVAN" },
];
const airconSizes = [
  { hp: 1, area: "14–17 SQM" }, { hp: 1.5, area: "18–22 SQM" },
  { hp: 2, area: "23–35 SQM" }, { hp: 2.5, area: "36–41 SQM" },
  { hp: 3, area: "42–47 SQM" },
];
const sheetSizes = { ONE: 1, TWO: 2, FOUR: 4, SIX: 6, SMALL_APPS: 6, CARAVAN: 6, AIRCON: 5 };

function airconSlot(product: Product) {
  for (const value of [product.description, product.model]) {
    const capacity = value?.match(/(\d+(?:\.\d+)?)\s*HP\b/i);
    const slot = airconSizes.findIndex(size => size.hp === Number(capacity?.[1]));
    if (slot >= 0) return slot;
  }
  return -1;
}

function airconSheets(queue: Product[]) {
  const brands = new Map<string, (Product | null)[][]>();
  for (const product of queue) {
    const slot = airconSlot(product);
    if (slot < 0) continue;
    const brand = product.brand.trim().toUpperCase();
    const sheets = brands.get(brand) ?? [];
    let sheet = sheets.find(rows => !rows[slot]);
    if (!sheet) {
      sheet = airconSizes.map(() => null);
      sheets.push(sheet);
    }
    sheet[slot] = product;
    brands.set(brand, sheets);
  }
  return [...brands].sort(([a], [b]) => a.localeCompare(b)).flatMap(([brand, sheets]) =>
    sheets.map((rows, index) => ({ brand, rows, key: brand + ":" + index })),
  );
}

const pageSize = 5;

function Pagination({ page, totalPages, label, busy = false, onPage }: {
  page: number;
  totalPages: number;
  label: string;
  busy?: boolean;
  onPage: (page: number) => void;
}) {
  return <form className="legacy-pagination" aria-label={label} onSubmit={event => {
    event.preventDefault();
    const value = Number(new FormData(event.currentTarget).get("page"));
    if (!busy && Number.isSafeInteger(value) && value >= 1 && value <= totalPages) onPage(value);
  }}>
    <button type="button" aria-label="First page" disabled={busy || page <= 1} onClick={() => onPage(1)}>«</button>
    <button type="button" aria-label="Previous page" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>‹</button>
    <label><input key={page} name="page" type="number" min={1} max={totalPages} required aria-label={label + " page number"} defaultValue={page} disabled={busy} /> of {totalPages}</label>
    <button type="button" aria-label="Next page" disabled={busy || page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
    <button type="button" aria-label="Last page" disabled={busy || page >= totalPages} onClick={() => onPage(totalPages)}>»</button>
    <button type="submit" disabled={busy}>Go</button>
  </form>;
}

function BlankRows({ used, columns = 8, capacity = pageSize }: { used: number; columns?: number; capacity?: number }) {
  return Array.from({ length: Math.max(0, capacity - used) }, (_, index) =>
    <tr className="legacy-blank-row" aria-hidden="true" key={index}><td colSpan={columns}>&nbsp;</td></tr>
  );
}
const amount = (value: number | null | undefined) => Number(value || 0);
const peso = (value: number | null | undefined) => "₱ " + amount(value).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const priceNow = (product: Product) => amount(product.tag_this);
const offerDate = (date: string) => new Date(date + "T00:00:00Z")
  .toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "UTC" });
const installments = (product: Product) => ([6, 9, 12, 18, 24] as const)
  .map(months => ({ months, total: amount(product[`months_${months}`]) }))
  .filter(({ total }) => total > 0);
function InstallmentOfferTable({ product, caption }: { product: Product; caption: string }) {
  const rows = installments(product);
  return <table className="legacy-product-installment-table">
    <caption>{caption}</caption>
    <thead><tr><th scope="col">Term</th><th scope="col">Total installment</th><th scope="col">Monthly payment</th></tr></thead>
    <tbody>
      {rows.map(({ months, total }) =>
        <tr key={months}><th scope="row">{months} months</th><td>{peso(total)}</td><td>{peso(total / months)}</td></tr>
      )}
      {!rows.length && <tr><td colSpan={3}>No installment prices available.</td></tr>}
    </tbody>
  </table>;
}
const memoInfo = (product: Product | null): MemoInfo | null => {
  if (!product) return null;
  return Array.isArray(product.price_memos) ? product.price_memos[0] ?? null : product.price_memos;
};
const memoLabel = (memo: MemoInfo | null, product: Product | null) => {
  const memoId = memo?.memo_id || "";
  if (!/^PDF-[a-f0-9]{64}$/i.test(memoId)) return memoId.replace(/~(?:KIOSK|REGULAR)$/,"")+(memo?.memo_type==="KIOSK_MEMO_LIST"?" · KIOSK":"");
  const source = memo?.source_file || product?.source_file;
  return source?.trim().replace(/\.pdf$/i, "") || memoId;
};
function subdealerLifecycleLabel(product: Product) {
  if (product.early_print_only) return "UPCOMING · EARLY PRINT ONLY" + (product.selling_starts_on ? " · Starts " + product.selling_starts_on : "");
  if (product.selling_ends_on && product.selling_ends_on < philippineToday()) return "LAST EFFECTIVE · VERIFY PERIOD";
  return "CURRENT";
}
function MemoSummary({ product }: { product: Product }) {
  const memo = memoInfo(product);
  const label = memoLabel(memo, product);
  if (!label) return null;
  return <><br /><small>{product.campaign && <strong>{product.campaign} · </strong>}{label}{memo?.period ? <> · {formatPromotionPeriod(memo.period)}</> : null}{product.campaign === "SUBDEALER" && <> · <strong>{subdealerLifecycleLabel(product)}</strong></>}</small></>;
}
function SearchOfferLabel({ product }: { product: Product }) {
  const memo = memoInfo(product);
  if (!memo) return null;
  const label = product.campaign === "SUBDEALER" ? "SUBDEALER · RESTRICTED · " + subdealerLifecycleLabel(product)
    : product.campaign
    ? product.campaign + " PROMO"
    : /^PDF-[a-f0-9]{64}$/i.test(memo.memo_id) ? "PROMO" : memo.memo_type==="KIOSK_MEMO_LIST" ? "KIOSK MONTHLY" : "REGULAR MONTHLY";
  return <><br /><small><strong>{label}</strong></small></>;
}

const endDate = (period: string) => {
  const raw = String(period || "").trim();
  let match = raw.match(/^([A-Za-z]+)\s+\d{1,2}\s*[-–—]\s*(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(\d{4})$/i);
  if (match) {
    const date = new Date(Number(match[3]), new Date(match[1] + " 1, " + match[3]).getMonth(), Number(match[2]));
    return isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }
  match = raw.match(/([A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?\s*,?\s*\d{4})\s*(?:to|[-–—])\s*([A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?\s*,?\s*\d{4})/i);
  if (match) {
    const date = new Date(match[2].replace(/(st|nd|rd|th)/gi, ""));
    return isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }
  match = raw.match(/(\d{4}-\d{2}-\d{2})\s*(?:to|[-–—])\s*(\d{4}-\d{2}-\d{2})/i);
  if (match) {
    const date = new Date(match[2] + "T00:00:00");
    return isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }
  const dates = raw.match(/[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*\d{4})?/g) || [];
  if (dates.length) {
    const date = new Date(dates[dates.length - 1].replace(/(st|nd|rd|th)/gi, ""));
    return isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }
  return "";
};
const displayStatus = (product: Product) => {
  if (product.price_tag_status === "SRP ONLY") return "SRP ONLY";
  if (product.eligible_for_price_tag === true || String(product.price_tag_status || "").toUpperCase().includes("ELIGIBLE")) return "YES";
  if (product.eligible_for_price_tag === false || product.price_tag_status) return "NO";
  return "NO";
};
const modelLabel = (product: Product) => product.description?.trim() || product.model || "View details";

export default function ProductSearch({
  branchCode,
  branchName = "",
  username = "",
  legacyRole = "",
  systemRole = "",
  demoProducts,
}: {
  branchCode: string;
  branchName?: string;
  username?: string;
  legacyRole?: string;
  systemRole?: string;
  demoProducts?: readonly Product[];
}) {
  const demo = demoProducts !== undefined;
  useEffect(() => {
    if (window.location.hash === "#print-price-tags") {
      document.getElementById("print-price-tags")?.scrollIntoView();
    }
  }, []);
  useEffect(() => {
    const sidebar = document.querySelector<HTMLElement>(".ptg-sidebar");
    if (!sidebar) return;
    const updateOffset = () => document.documentElement.style.setProperty("--ptg-mobile-sidebar-height", `${sidebar.getBoundingClientRect().height}px`);
    updateOffset();
    const observer = new ResizeObserver(updateOffset);
    observer.observe(sidebar);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty("--ptg-mobile-sidebar-height"); };
  }, []);

  const [term, setTerm] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [queue, setQueue] = useState<Product[]>([]);
  const hasQueuedProducts = queue.length > 0;
  const searchSize = hasQueuedProducts ? 5 : 10;
  const [batchPlannerEnabled, setBatchPlannerEnabled] = useState(false);
  const [batchDefaultFormat, setBatchDefaultFormat] = useState<FormatKey>("ONE");
  const [printPreferences, setPrintPreferences] = useState<Record<string, { format: FormatKey; copies: number }>>({});
  const [bulkBrand, setBulkBrand] = useState("");
  const [priceChangeView,setPriceChangeView]=useState<"newToday"|"expiringToday"|"expiringTomorrow"|"conflicts"|"replacements">("newToday");
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [registryBusy,setRegistryBusy]=useState(false);
  const registryLock=useRef(false);
  const queueRef=useRef(queue);queueRef.current=queue;
  const [activeProduct, setActiveProduct] = useState<Product | null>(null);
  const [inStock, setInStock] = useState(false);
  const [memoFilter, setMemoFilter] = useState<MemoFilter>("all");
  const [showSubdealer, setShowSubdealer] = useState(false);
  const [campaigns, setCampaigns] = useState<string[]>([]);
  const [campaign, setCampaign] = useState("");
  const [stock, setStock] = useState<StockInfo | null>(null);
  const [searchStock, setSearchStock] = useState<{ rows: Product[]; quantities: Record<string, number | null> }>({ rows: [], quantities: {} });
  const [stockMessage, setStockMessage] = useState("");
  const [comparableOffers, setComparableOffers] = useState<Product[]>([]);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [comparisonPartial, setComparisonPartial] = useState(false);
  const [comparisonMessage, setComparisonMessage] = useState("");
  const [insights, setInsights] = useState<ProductSalesInsights | null>(null);
  const [insightsMessage, setInsightsMessage] = useState("");
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [showBranchStock, setShowBranchStock] = useState(false);
  const [serialBranch, setSerialBranch] = useState<BranchStock | null>(null);
  const [serials, setSerials] = useState<StockSerial[] | null>(null);
  const [serialPage, setSerialPage] = useState(1);
  const serialPageCount = Math.max(1, Math.ceil((serials?.length ?? 0) / 10));
  const serialPageItems = serials?.slice((serialPage - 1) * 10, serialPage * 10) ?? [];
  const [serialMessage, setSerialMessage] = useState("");
  const inventoryEnabled = usesEdgeData && !demo;
  // This feature requires separate opt-in at PTG frontend, PTG Edge and
  // Sales Tracker Edge. Until then, no sales information is requested.
  const salesInsightsEnabled = inventoryEnabled && process.env.NEXT_PUBLIC_PTG_SALES_INSIGHTS_ENABLED === "true";
  const [page, setPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");
  const searchRequest = useRef(0);
  const searchAbort = useRef<AbortController | null>(null);
  const pendingSearchKey = useRef<string | null>(null);
  const requestedSearch = useRef<{query:string; page:number; onlyStock:boolean; filter:MemoFilter; campaign:string; subdealer:boolean; size:number} | null>(null);
  const [lastSearchKey, setLastSearchKey] = useState(() => productSearchKey("", 1, false, "all", "", false));
  const [searchFailed, setSearchFailed] = useState(false);
  const [queuePage, setQueuePage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [format, setFormat] = useState<FormatKey>("ONE");
  const [refreshingLogos, setRefreshingLogos] = useState(false);
  const dailyPriceCenterEnabled = process.env.NEXT_PUBLIC_PTG_ENABLE_DAILY_PRICE_CENTER === "true";
  const [showPriceCenter, setShowPriceCenter] = useState(false);
  const priceCenterRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (showPriceCenter) priceCenterRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [showPriceCenter]);
  const [logoMessage, setLogoMessage] = useState("");
  const [logoVersion, setLogoVersion] = useState(0);
  const [logos, setLogos] = useState<LogoMap>(() => demo ? {
    appHeader: { url: withBasePath("/legacy-ptg/app-header.png"), originalFileName: "app-header.png", updatedAt: "" },
    header: { url: withBasePath("/legacy-ptg/price-tag-header.png"), originalFileName: "price-tag-header.png", updatedAt: "" },
    social: { url: withBasePath("/legacy-ptg/price-tag-footer.png"), originalFileName: "price-tag-footer.png", updatedAt: "" },
  } : {});

  const refreshLogos = useCallback(async () => {
    try {
      const response = usesEdgeAssets
        ? await requestPtgLogos("GET")
        : await fetch("/api/logos", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload.ok) return false;
      setLogos(payload.logos || {});
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!demo) void refreshLogos();
  }, [demo, refreshLogos]);

  async function refreshArtwork() {
    setRefreshingLogos(true);
    setLogoMessage("");
    try {
      if (await refreshLogos()) {
        setLogoVersion(value => value + 1);
        setLogoMessage("Logos refreshed.");
      } else {
        setLogoMessage("Could not refresh logos. Try again.");
      }
    } finally {
      setRefreshingLogos(false);
    }
  }

  const loadProducts = useCallback(async (query: string, requestedPage: number, onlyStock = false, filter: MemoFilter = "all", selectedCampaign = "", includeSubdealer = false, size = queueRef.current.length ? 5 : 10) => {
    const key = productSearchKey(query, requestedPage, onlyStock, filter, selectedCampaign, includeSubdealer, size);
    requestedSearch.current = {query, page:requestedPage, onlyStock, filter, campaign:selectedCampaign, subdealer:includeSubdealer, size};
    if (pendingSearchKey.current === key && searchAbort.current && !searchAbort.current.signal.aborted) return;
    const request = ++searchRequest.current;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    pendingSearchKey.current = key;
    setLastSearchKey(key);
    setSearchFailed(false);
    setResults([]);
    setTotal(0);
    setMessage("");
    setLoading(true);
    try {
      let payload: { ok: boolean; products: Product[]; total: number; page: number; campaigns?: string[] };
      if (demoProducts) {
        const term = query.trim().toLowerCase();
        const matches = demoProducts.filter(product =>
          [product.brand, product.model, product.barcode, product.description].some(value => value.toLowerCase().includes(term)));
        const start = (requestedPage - 1) * size;
        payload = { ok: true, products: matches.slice(start, start + size), total: matches.length, page: requestedPage };
      } else {
        // The existing API always returns five rows. Expand the empty-queue
        // view by joining consecutive pages; keep memo/stock permissions server-side.
        const fetchPage = async (backendPage: number): Promise<typeof payload> => {
          if (usesEdgeData) {
            return await invokePtgData("ptg-products", {
              action: "search", q: query.trim(), page: backendPage,
              in_stock: onlyStock, regular_only: filter === "regular",
              promotions_only: filter === "promotion", campaign: selectedCampaign,
              include_subdealer: includeSubdealer, memo_format:workbookMemoFormat(filter),
            }, controller.signal) as typeof payload;
          }
          const params = new URLSearchParams({ page: String(backendPage) });
          if (query.trim()) params.set("q", query.trim());
          const response = await fetch("/api/products/search?" + params.toString(), { cache: "no-store", signal: controller.signal });
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error(result.message || "Search failed.");
          return result;
        };
        const firstBackendPage = (requestedPage - 1) * (size / pageSize) + 1;
        const first = await fetchPage(firstBackendPage);
        if (!first.ok || !Array.isArray(first.products)) throw new Error("Search failed.");
        let products = first.products;
        if (size === 10 && firstBackendPage * pageSize < first.total) {
          if (controller.signal.aborted || request !== searchRequest.current) return;
          const second = await fetchPage(firstBackendPage + 1);
          if (!second.ok || !Array.isArray(second.products) || second.total !== first.total) {
            throw new Error("Search results changed. Please retry.");
          }
          products = [...products, ...second.products];
          if (new Set(products.map(item => item.id)).size !== products.length) {
            throw new Error("Search results changed. Please retry.");
          }
        }
        payload = {...first, products, page:requestedPage};
      }
      if (!payload.ok || !Array.isArray(payload.products)) throw new Error("Search failed.");
      if (controller.signal.aborted || request !== searchRequest.current) return;
      setSearchQuery(query);
      setCampaigns(payload.campaigns ?? []);
      setResults(payload.products as Product[]);
      setTotal(Number(payload.total || 0));
      setPage(Number(payload.page || requestedPage));
      setMessage(query.trim()
        ? (payload.total ? payload.total + " matching price entries." : "No matching products found.")
        : filter === "promotion"
          ? (payload.total ? "Promotion offers." : "No promotion offers found.")
          : filter === "regular"
            ? (payload.total ? "Regular memo offers." : "No regular memo offers found.")
            : workbookMemoFormat(filter) ? (payload.total ? "Selected workbook format offers." : "No offers in the selected workbook format.")
            : (payload.total ? "Memo and SRP products." : "No memo or SRP products found."));
    } catch (error) {
      if (!controller.signal.aborted && request === searchRequest.current) {
        setResults([]);
        setTotal(0);
        setPage(1);
        setSearchFailed(true);
        setMessage(error instanceof Error ? error.message : "Search failed.");
      }
    } finally {
      if (searchAbort.current === controller) {
        searchAbort.current = null;
        pendingSearchKey.current = null;
      }
      if (!controller.signal.aborted && request === searchRequest.current) setLoading(false);
    }
  }, [demoProducts]);

  useEffect(() => {
    void loadProducts("", 1);
    return () => { ++searchRequest.current; searchAbort.current?.abort(); searchAbort.current = null; pendingSearchKey.current = null; };
  }, [loadProducts]);

  useEffect(() => {
    const previous = requestedSearch.current;
    if (!previous || previous.size === searchSize) return;
    // Keep the first previously visible result on the new page, even when
    // the queue is cleared via bulk controls or a price-filter change.
    const nextPage = Math.floor((previous.page - 1) * previous.size / searchSize) + 1;
    void loadProducts(previous.query, nextPage, previous.onlyStock, previous.filter, previous.campaign, previous.subdealer, searchSize);
  }, [searchSize, loadProducts]);

  // Fetch only visible, distinct barcodes, after search results render. Keep
  // the existing authorized inventory endpoint and limit concurrent reads.
  useEffect(() => {
    if (!inventoryEnabled || !results.length) return;
    const controller = new AbortController();
    const barcodes = [...new Set(results.map(product => product.barcode).filter(Boolean))];
    setSearchStock({ rows: results, quantities: {} });
    let next = 0;
    const worker = async () => {
      while (!controller.signal.aborted && next < barcodes.length) {
        const barcode = barcodes[next++];
        let quantity: number | null = null;
        try {
          const value = await invokePtgData("ptg-products", { action: "inventory", barcode }, controller.signal) as StockInfo;
          if (typeof value.quantity === "number" && Number.isFinite(value.quantity) && value.quantity >= 0) quantity = value.quantity;
        } catch { /* Unavailable is not zero. */ }
        if (!controller.signal.aborted) setSearchStock(previous => previous.rows === results
          ? { rows: results, quantities: { ...previous.quantities, [barcode]: quantity } } : previous);
      }
    };
    void Promise.all(Array.from({ length: Math.min(3, barcodes.length) }, worker));
    return () => controller.abort();
  }, [inventoryEnabled, results]);
  const detailBarcode = detailProduct?.barcode;
  const availableBranches = stock?.branches?.filter(item => (item.quantity ?? 0) > 0) ?? [];
  const showOwnBranchStock = Boolean(branchCode) && (systemRole === "BRANCH_ADMIN" || systemRole === "BRANCH_USER");
  const ownBranchStock = showOwnBranchStock ? stock?.branches?.find(item => item.locationCode === branchCode) : undefined;
  const ownBranchLabel = branchName.trim() || ownBranchStock?.name || branchCode;
  const ownBranchQuantity = ownBranchStock?.quantity;
  useEffect(() => {
    if (!inventoryEnabled || !detailBarcode) return;
    let current = true;
    const controller=new AbortController();
    void invokePtgData("ptg-products", { action: "inventory", barcode: detailBarcode },controller.signal)
      .then(value => { if (current) setStock(value as StockInfo); })
      .catch(error => { if (current) setStockMessage(error instanceof Error ? error.message : "Inventory unavailable."); });
    return () => { current = false;controller.abort(); };
  }, [inventoryEnabled, detailBarcode]);

  useEffect(() => {
    if (!salesInsightsEnabled || !detailBarcode) {
      setInsights(null);
      setInsightsMessage("");
      setInsightsLoading(false);
      return;
    }
    let active = true;
    const controller=new AbortController();
    setInsights(null);
    setInsightsMessage("");
    setInsightsLoading(true);
    void invokePtgData("ptg-products", { action: "insights", barcode: detailBarcode },controller.signal)
      .then(data => { if (active) setInsights(data as unknown as ProductSalesInsights); })
      .catch(error => { if (active) setInsightsMessage(error instanceof Error ? error.message : "Sales activity unavailable."); })
      .finally(() => { if (active) setInsightsLoading(false); });
    return () => { active = false;controller.abort(); };
  }, [salesInsightsEnabled, detailBarcode]);

  useEffect(() => {
    if (!usesEdgeData || demo || !detailBarcode) {
      setComparableOffers([]);
      setComparisonLoading(false);
      setComparisonPartial(false);
      setComparisonMessage("");
      return;
    }
    let current = true;
    const controller=new AbortController();
    setComparableOffers([]);
    setComparisonMessage("");
    setComparisonPartial(false);
    setComparisonLoading(true);
    const permittedSubdealer = showSubdealer && canSeeSubdealer;
    void invokePtgData("ptg-products", {
      action: "comparable-offers", barcode: detailBarcode, include_subdealer: permittedSubdealer,
    },controller.signal).then(response => {
      if (!current) return;
      const payload = response as { products?: Product[]; partial?: boolean };
      setComparableOffers(Array.isArray(payload.products) ? payload.products : []);
      setComparisonPartial(payload.partial === true);
    }).catch(error => { if (current) setComparisonMessage(
      error instanceof Error ? error.message : "Additional comparable offers could not be checked."
    ); }).finally(() => { if (current) setComparisonLoading(false); });
    return () => { current = false;controller.abort(); };
  }, [detailBarcode, usesEdgeData, demo, showSubdealer, systemRole, legacyRole]);

  useEffect(() => {
    if (!inventoryEnabled || !detailBarcode || !serialBranch) return;
    let current = true;
    const controller = new AbortController();
    void invokePtgData("ptg-products", { action: "inventory", barcode: detailBarcode, include_serials: true, branch_code: serialBranch.code }, controller.signal)
      .then(value => { if (current) setSerials((value.serials ?? []) as StockSerial[]); })
      .catch(error => { if (current) setSerialMessage(error instanceof Error ? error.message : "Serials unavailable."); });
    return () => { current = false; controller.abort(); };
  }, [inventoryEnabled, detailBarcode, serialBranch]);

  const totalPages = Math.max(1, Math.ceil(total / searchSize));
  const queueTotalPages = Math.max(1, Math.ceil(queue.length / pageSize));
  const visibleQueuePage = Math.min(queuePage, queueTotalPages);
  const queueRows = queue.slice((visibleQueuePage - 1) * pageSize, visibleQueuePage * pageSize);
  const firstResult = total ? (page - 1) * searchSize + 1 : 0;
  const lastResult = Math.min(page * searchSize, total);
  const currentMemo = memoInfo(activeProduct);
  const detailMemo = memoInfo(detailProduct);
  const detailUnitOnly = detailProduct?.unit_only_offer ?? null;

  function openProductDetails(product: Product) {
    if (!detailProduct || detailProduct.barcode !== product.barcode) {
      setStock(null);
      setStockMessage("");
      setShowBranchStock(false);
      setSerialBranch(null);
      setSerials(null);
      setSerialMessage("");
    }
    setActiveProduct(product);
    setDetailProduct(product);
  }
  function openSearchStock(product: Product) {
    setStock(null);
    setStockMessage("");
    setSerialBranch(null);
    setSerials(null);
    setSerialMessage("");
    setShowBranchStock(true);
    setActiveProduct(product);
    setDetailProduct(product);
  }
  function openBranchSerials(branch: BranchStock) {
    setSerials(null);
    setSerialMessage("");
    setSerialPage(1);
    setSerialBranch(branch);
  }
  const canManageBranch = systemRole === "BRANCH_ADMIN";
  const normalizedLegacyRole = legacyRole.trim().toUpperCase();
  const canSeeSubdealer = systemRole === "SYSTEM_ADMIN" ||
    (systemRole === "BRANCH_ADMIN" && normalizedLegacyRole === "BRANCH MANAGER") ||
    (["BRANCH_USER", "BRANCH_ADMIN"].includes(systemRole) && normalizedLegacyRole === "TEAM LEADER");
  // Team Leaders get subdealer offers, not separate cash-payment metadata.
  const canSeeCashPrice = systemRole === "SYSTEM_ADMIN" ||
    (canManageBranch && normalizedLegacyRole === "BRANCH MANAGER");

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadProducts(term, 1, inStock, memoFilter, campaign, showSubdealer);
  }

  function changeMemoFilter(filter: MemoFilter) {
    setMemoFilter(filter);
    void loadProducts(term, 1, inStock, filter, campaign, showSubdealer);
  }

  async function centralProduct(offerId:string,barcode:string,expectedBranch:string){
    const data=await invokePtgData("ptg-products",{action:"registry-print",offerId,barcode,branchCode:expectedBranch,printTermsVersion:2},AbortSignal.timeout(20000));
    const product=data.product as Product|undefined;
    if(!product||product.registry_offer_id!==offerId||product.barcode!==barcode||product.eligible_for_price_tag!==true||typeof data.branchCode!=="string"||(expectedBranch&&data.branchCode!==expectedBranch))
      throw Error("Central offer could not be verified.");
    if(product.registry_payment_profile&&product.registry_payment_profile!=="verified_payday_tag_this_v1")throw Error("Unsupported central payment-term profile.");
    return {...product,registry_branch_code:data.branchCode as string};
  }
  async function verifyCentralQueue(products:Product[]){
    const unique=new Map(products.filter(p=>p.registry_offer_id).map(p=>[p.registry_offer_id!,p]));
    for(const product of unique.values()){
      const current=await centralProduct(product.registry_offer_id!,product.barcode,product.registry_branch_code||branchCode);
      const fields=["id","memo_id","barcode","brand","category","description","model","sub_category","srp","tag_this","cash_payment","has_cash_payment","months_6","months_9","months_12","months_18","months_24","remarks","campaign","source_file","selling_starts_on","selling_ends_on","registry_source_page","registry_branch_code","registry_payment_profile"] as const;
      if(fields.some(field=>product[field]!==current[field]))throw Error("Central price or terms changed for "+product.barcode+". Remove it and select the offer again.");
    }
  }
  function toggleProduct(product: Product, checked: boolean) {
    const next = checked
      ? (queue.some(item => item.id === product.id) ? queue : [...queue, product])
      : queue.filter(item => item.id !== product.id);
    setQueue(next);
    setQueuePage(current => Math.min(current, Math.max(1, Math.ceil(next.length / pageSize))));
    setActiveProduct(checked ? product : (activeProduct?.id === product.id ? next[next.length - 1] ?? null : activeProduct));
  }

  function toggleVisible(checked: boolean) {
    const next = checked
      ? [...queue, ...results.filter(product => !queue.some(item => item.id === product.id))]
      : queue.filter(item => !results.some(product => product.id === item.id));
    setQueue(next);
    setQueuePage(current => Math.min(current, Math.max(1, Math.ceil(next.length / pageSize))));
    setActiveProduct(checked ? results[0] ?? activeProduct : (next[next.length - 1] ?? null));
  }

  function addVisibleBrand() {
    if (!bulkBrand.trim()) return;
    const { queue: next, matching, additions } = appendVisibleBrandOffers(queue, results, bulkBrand);
    if (!matching.length) {
      setMessage("No visible products match the selected brand on this page.");
      return;
    }
    setQueue(next);
    setQueuePage(current => Math.min(current, Math.max(1, Math.ceil(next.length / pageSize))));
    setActiveProduct(matching[0]);
    setMessage(additions.length + " new " + bulkBrand + " offer(s) added from the current search page. Other pages are not automatically selected.");
  }

  function setPrintFormat(next: FormatKey) {
    setFormat(next);
    if (queue.length) setMessage(queue.length + " selected product(s) ready to print.");
  }

  const compact = format === "SIX" || format === "SMALL_APPS" || format === "CARAVAN";
  const srpOnly = format === "SMALL_APPS" || format === "CARAVAN";
  const plannedGroups = groupedPrintPlan(queue, printPreferences, batchDefaultFormat);
  const printQueue = expandedPrintBatch(queue, printPreferences, format, batchDefaultFormat, batchPlannerEnabled);
  const invalidAircon = format === "AIRCON" ? printQueue.filter(product => airconSlot(product) < 0) : [];
  const invalidCentralFormat=printQueue.some(product=>product.registry_payment_profile&&(!["ONE","TWO","FOUR"].includes(format)||product.registry_payment_profile!=="verified_payday_tag_this_v1"));
  const printable = invalidAircon.length === 0&&!invalidCentralFormat;
  const airconPages = format === "AIRCON" ? airconSheets(printQueue) : [];
  const tagsPerSheet = sheetSizes[format];
  const sheets = Array.from({ length: Math.ceil(printQueue.length / tagsPerSheet) }, (_, index) => printQueue.slice(index * tagsPerSheet, (index + 1) * tagsPerSheet));
  const printReview = reviewPrintQueue(printQueue, format, { airconPages: airconPages.length });
  const currentPrintState=useRef({queue,format,preferences:printPreferences,defaultFormat:batchDefaultFormat,planned:batchPlannerEnabled});
  currentPrintState.current={queue,format,preferences:printPreferences,defaultFormat:batchDefaultFormat,planned:batchPlannerEnabled};
  function printStateUnchanged(){const now=currentPrintState.current;return now.queue===queue&&now.format===format&&now.preferences===printPreferences&&now.defaultFormat===batchDefaultFormat&&now.planned===batchPlannerEnabled;}

  const [savingPdf, setSavingPdf] = useState(false);

  async function saveTagsPdf() {
    if (!printQueue.length || !printable || savingPdf || registryLock.current) return;
    setSavingPdf(true);
    setMessage("");
    let captureHost: HTMLDivElement | null = null;
    let captureStyles: HTMLStyleElement | null = null;
    try {
      await verifyCentralQueue(printQueue);
      if(!printStateUnchanged())throw Error("Print queue or format changed. Review it and save again.");
      const sourcePreview = document.querySelector<HTMLElement>(".ptg-print-preview");
      const sourceSheets = sourcePreview?.querySelectorAll<HTMLElement>(":scope > .legacy-print-sheet");
      if (!sourcePreview || !sourceSheets?.length) throw new Error("No printable price-tag sheets were found.");

      // Reuse the real print CSS, but apply it to a temporary screen-rendered
      // copy before taking screenshots. Scoping avoids changing the live UI.
      const scopedRules: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules)) {
            if (!(rule instanceof CSSMediaRule) || !/\bprint\b/.test(rule.conditionText)) continue;
            for (const inner of Array.from(rule.cssRules)) {
              if (!(inner instanceof CSSStyleRule)) continue;
              if (/^(?:body\s*\*|html\s*,\s*body)/.test(inner.selectorText)) continue;
              const selector = inner.selectorText.split(",")
                .map(part => ".ptg-pdf-capture " + part.trim()).join(", ");
              scopedRules.push(selector + "{" + inner.style.cssText + "}");
            }
          }
        } catch {
          // Styles from extensions/cross-origin sources cannot be inspected.
        }
      }
      if (!scopedRules.some(rule => rule.includes(".legacy-print-sheet"))) {
        throw new Error("Price-tag print styles could not be loaded.");
      }
      const landscape = format === "TWO" || format === "AIRCON";
      const widthPt = landscape ? 792 : 612;
      const heightPt = landscape ? 612 : 792;
      captureStyles = document.createElement("style");
      captureStyles.textContent = scopedRules.join("\n") +
        "\n.ptg-pdf-capture .ptg-print-preview{display:block!important;position:static!important;width:auto!important;margin:0!important;padding:0!important}" +
        "\n.ptg-pdf-capture .legacy-print-sheet{margin:0!important;box-shadow:none!important}";
      document.head.appendChild(captureStyles);

      captureHost = document.createElement("div");
      captureHost.className = "ptg-pdf-capture";
      captureHost.style.cssText = "position:absolute;left:-20000px;top:0;pointer-events:none;z-index:-1;background:#fff;width:" +
        (landscape ? "1056px" : "816px") + ";";
      const preview = sourcePreview.cloneNode(true) as HTMLElement;
      captureHost.appendChild(preview);
      document.body.appendChild(captureHost);
      const sheets = Array.from(preview.querySelectorAll<HTMLElement>(":scope > .legacy-print-sheet"));
      await document.fonts.ready;
      await Promise.allSettled(Array.from(preview.querySelectorAll("img")).map(img => img.decode()));
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
        import("html2canvas-pro"), import("jspdf"),
      ]);
      const pdf = new jsPDF({
        orientation: landscape ? "landscape" : "portrait",
        unit: "pt", format: "letter", compress: true,
      });
      // html2canvas does not faithfully reproduce Chrome's CSS zoom on the
      // 1/2 and 2x2 price-tag grids. Render each tag unscaled at its native
      // 7.8in x 10.4in size, then position the bitmap at the exact printed
      // scale in the PDF. All other formats keep their original sheet capture.
      const nativeTagHost = document.createElement("div");
      nativeTagHost.style.cssText =
        "position:absolute;left:0;top:0;width:7.8in;height:10.4in;background:#fff;";
      captureHost.appendChild(nativeTagHost);
      const nativeScale = format === "TWO" ? .65 : .47;
      const tagWidthIn = 7.8 * nativeScale;
      const tagHeightIn = 10.4 * nativeScale;
      const columns = 2;
      const rows = format === "TWO" ? 1 : 2;
      const startXPt = (widthPt - tagWidthIn * columns * 72) / 2;
      const startYPt = (heightPt - tagHeightIn * rows * 72) / 2;

      for (let i = 0; i < sheets.length; i++) {
        if (i > 0) pdf.addPage("letter", landscape ? "landscape" : "portrait");
        if (format === "TWO" || format === "FOUR") {
          const tags = Array.from(sheets[i].querySelectorAll<HTMLElement>(":scope > .legacy-price-tag"));
          if (!tags.length) throw new Error("No price tags found in PDF sheet.");
          for (let t = 0; t < tags.length; t++) {
            const tag = tags[t].cloneNode(true) as HTMLElement;
            tag.style.zoom = "1";
            tag.style.transform = "none";
            nativeTagHost.replaceChildren(tag);
            await Promise.allSettled(Array.from(tag.querySelectorAll("img")).map(img => img.decode()));
            const canvas = await html2canvas(tag, {
              backgroundColor: "#ffffff", scale: 2, useCORS: true, logging: false,
              width: 749, height: 998,
            });
            if (!canvas.width || !canvas.height) throw new Error("Could not render the full-size price tag.");
            const column = t % columns, row = Math.floor(t / columns);
            pdf.addImage(canvas.toDataURL("image/png"), "PNG",
              startXPt + column * tagWidthIn * 72,
              startYPt + row * tagHeightIn * 72,
              tagWidthIn * 72, tagHeightIn * 72);
          }
          if (demo) {
            pdf.setFont("helvetica", "bold");
            pdf.setFontSize(12);
            pdf.setTextColor("#222222");
            pdf.text("DEMO ONLY - SAMPLE PRICES", widthPt / 2, heightPt - 14.4,
              { align: "center" });
          }
        } else {
          const canvas = await html2canvas(sheets[i], {
            backgroundColor: "#ffffff", scale: 2, useCORS: true, logging: false,
            width: landscape ? 1056 : 816,
            height: landscape ? 816 : 1056,
          });
          if (!canvas.width || !canvas.height) throw new Error("A price-tag sheet could not be rendered.");
          pdf.addImage(canvas.toDataURL("image/png"), "PNG", 0, 0, widthPt, heightPt);
        }
      }
      const today = new Date();
      const fileName = (demo ? "DEMO_" : "") + "FIRST_MEGASAVER_PRICE_TAGS_" +
        today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") +
        "-" + String(today.getDate()).padStart(2, "0") + ".pdf";
      await verifyCentralQueue(printQueue);
      if(!printStateUnchanged())throw Error("Print queue or format changed. Review it and save again.");
      pdf.save(fileName);
      setMessage("PDF download requested (" + sheets.length + " sheet(s)). Check your Downloads folder.");
    } catch (error) {
      setMessage("Could not save PDF: " + (error instanceof Error ? error.message : "Export failed.") +
        " No print job was sent.");
    } finally {
      captureHost?.remove();
      captureStyles?.remove();
      setSavingPdf(false);
    }
  }

  async function printTags() {
    if(registryLock.current||savingPdf)return;
    if (!printQueue.length) {
      setMessage(batchPlannerEnabled ? "Select a batch with queued products to print." : "Select at least one product before printing.");
      return;
    }
    if (!printable) {
      setMessage(invalidCentralFormat?"Verified Payday terms require 1, 1/2 or 2x2 price-tag format.":"Remove items without a supported Aircon capacity before printing.");
      return;
    }
    if(printQueue.some(p=>p.registry_offer_id)){
      registryLock.current=true;setRegistryBusy(true);
      try{await verifyCentralQueue(printQueue);if(!printStateUnchanged())throw Error("Print queue or format changed. Review it and print again.");}
      catch(error){setMessage(error instanceof Error?error.message:"Central price verification failed.");return;}
      finally{registryLock.current=false;setRegistryBusy(false);}
    }
    const date = new Date();
    document.title = (demo ? "DEMO_" : "") + "FIRST_MEGASAVER_PRICE_TAGS_" + date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
    window.print();
  }

  function airconBrandArtwork(brand: string) {
    const key = brand.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!key) return undefined;
    const normalized = ["TMAMA", "TOUGHMAM"].includes(key) ? "TOUGHMAMA" : key;
    const exact = artworkUrl(`aircon:${normalized}`);
    if (exact) return exact;
    const candidates = Object.keys(logos).filter((slot): slot is `aircon:${string}` => slot.startsWith("aircon:"))
      .filter(slot => {
        const name = slot.slice(7);
        return normalized.startsWith(name) || name.startsWith(normalized);
      });
    return candidates.length === 1 ? artworkUrl(candidates[0]) : undefined;
  }

  function artworkUrl(key: LogoKey) {
    const url = logos[key]?.url;
    return url ? url + (url.includes("?") ? "&" : "?") + "refresh=" + logoVersion : undefined;
  }

  const matchesCurrentSearch = lastSearchKey === productSearchKey(term, 1, inStock, memoFilter, campaign, showSubdealer, searchSize);
  const submittingSearch = loading && matchesCurrentSearch;
  const currentBranchLabel = branchName || ({ CAU: "Cauayan", ILA: "Ilagan", STG: "Santiago", TUG: "Tuguegarao" } as Record<string, string>)[branchCode.toUpperCase()] || branchCode;
  const visibleBrands = [...new Set(results.map(item => String(item.brand || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

  const [reviewDay,setReviewDay]=useState(()=>philippineToday());
  useEffect(()=>{const update=()=>setReviewDay(philippineToday());const timer=window.setInterval(update,30000);window.addEventListener("focus",update);return()=>{window.clearInterval(timer);window.removeEventListener("focus",update);};},[]);
  const auditScope=JSON.stringify([branchCode,username,systemRole,legacyRole,lastSearchKey,searchRequest.current,reviewDay]);
  const auditScopeRef=useRef(auditScope);auditScopeRef.current=auditScope;
  const auditAbort=useRef<AbortController|null>(null);
  const [audit,setAudit]=useState<{scope:string;offers:Product[];total:number;pages:number;completeSearch:boolean;checkedAt:string}>();
  const [auditBusy,setAuditBusy]=useState(false),[auditMessage,setAuditMessage]=useState("");
  const auditSession=useRef("");
  useEffect(()=>{
    if(demo)return;
    const check=()=>{
      if(auditSession.current&&getPtgAppSessionId()!==auditSession.current){
        auditSession.current="";auditAbort.current?.abort();auditAbort.current=null;setAudit(undefined);setAuditBusy(false);setAuditMessage("Session changed. Sign in again before reviewing prices.");
      }
    };
    window.addEventListener("storage",check);window.addEventListener("focus",check);return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[demo]);
  useEffect(()=>{auditAbort.current?.abort();auditAbort.current=null;setAudit(undefined);setAuditBusy(false);setAuditMessage("");return()=>{auditAbort.current?.abort();auditAbort.current=null;};},[auditScope]);
  // Use the already authorized search endpoint. No new RPC, role grant or automatic polling.
  async function reviewMatchingOffers(){
    if(auditAbort.current||loading||searchFailed||(!demoProducts&&!usesEdgeData))return;
    const controller=new AbortController();auditAbort.current=controller;
    const scope=auditScope,session=demo?"":getPtgAppSessionId();
    auditSession.current=session;
    if(!demo&&!session){auditAbort.current=null;setAuditMessage("Sign in again before reviewing prices.");return;}
    setAudit(undefined);setAuditBusy(true);setAuditMessage("Reviewing matching search results…");
    const valid=()=>!controller.signal.aborted&&auditScopeRef.current===scope&&(demo||getPtgAppSessionId()===session);
    try{
      const result=await collectVisibleOfferPages<Product>(async(page,signal)=>{
        if(!valid())throw Error("Search scope or session changed. Start a new review.");
        if(demoProducts){
          const q=searchQuery.trim().toLowerCase();
          const matches=demoProducts.filter(p=>[p.brand,p.model,p.barcode,p.description].some(v=>v.toLowerCase().includes(q)));
          return {ok:true,page,total:matches.length,products:matches.slice((page-1)*5,page*5)};
        }
        const data=await invokePtgData("ptg-products",{action:"search",q:searchQuery.trim(),page,in_stock:inStock,regular_only:memoFilter==="regular",promotions_only:memoFilter==="promotion",campaign,include_subdealer:showSubdealer,memo_format:workbookMemoFormat(memoFilter)},signal);
        if(!valid())throw Error("Search scope or session changed. Start a new review.");
        return data as {ok:boolean;page:number;total:number;products:Product[]};
      },{signal:controller.signal,maxPages:10,onProgress:p=>{if(valid())setAuditMessage("Reviewed "+p.loaded+" of "+p.total+" matching offers…");}});
      if(valid()){setAudit({...result,scope,checkedAt:new Date().toISOString()});setAuditMessage("Review complete for loaded matching records. Source search coverage is not full memo history.");}else if(!controller.signal.aborted&&auditScopeRef.current===scope)setAuditMessage("Session changed. Sign in again before reviewing prices.");
    }catch(error){if(valid())setAuditMessage(error instanceof Error?error.message:"Review unavailable.");}
    finally{if(auditAbort.current===controller){auditAbort.current=null;setAuditBusy(false);}}
  }
  const currentAudit=audit?.scope===auditScope&&!loading&&!searchFailed?audit:undefined;
  const dailyChanges=useMemo(()=>loading||searchFailed?null:visibleDailyPriceChanges(currentAudit?.offers??results,reviewDay),[currentAudit,results,loading,searchFailed,reviewDay]);
  const [tagHistory,setTagHistory]=useState<unknown>(null);
  const tagSession=useRef("");
  const tagGeneration=useRef(0);
  const [tagReview,setTagReview]=useState<{scope:string;queue:Product[];rows:InstalledTagReview[]}>();
  const [tagReviewBusy,setTagReviewBusy]=useState(false),[tagReviewMessage,setTagReviewMessage]=useState("");
  const tagScope=JSON.stringify([branchCode,username,systemRole,reviewDay]);
  const tagScopeRef=useRef(tagScope);tagScopeRef.current=tagScope;
  useEffect(()=>{tagGeneration.current++;tagSession.current="";setTagHistory(null);setTagReview(undefined);setTagReviewMessage("");},[tagScope]);
  useEffect(()=>{const check=()=>{if(tagSession.current&&tagSession.current!==getPtgAppSessionId()){tagGeneration.current++;tagSession.current="";setTagHistory(null);setTagReview(undefined);setTagReviewMessage("Session changed. Reopen the confirmed history.");}};window.addEventListener("focus",check);window.addEventListener("storage",check);return()=>{tagGeneration.current++;window.removeEventListener("focus",check);window.removeEventListener("storage",check);};},[]);
  const currentTagReview=tagReview?.scope===tagScope&&tagReview.queue===queue?tagReview:undefined;
  async function loadTagHistory(file:File|undefined){
    setTagHistory(null);setTagReview(undefined);setTagReviewMessage("");if(!file)return;
    const scope=tagScope,session=getPtgAppSessionId(),generation=++tagGeneration.current;tagSession.current=session;
    try{if(!session)throw Error("Sign in again.");if(file.size>500000)throw Error("History file must be at most 500 KB.");const history:unknown=JSON.parse(await file.text());compareInstalledTags(history,[],branchCode,reviewDay);if(tagGeneration.current!==generation||tagScopeRef.current!==scope||getPtgAppSessionId()!==session)return;setTagHistory(history);setTagReviewMessage("Confirmed display records loaded for this review only.");}catch(e){setTagReviewMessage(e instanceof Error?e.message:"Invalid history file.");}
  }
  const applySavedTagHistory=useCallback((history:unknown)=>{tagGeneration.current++;tagSession.current=getPtgAppSessionId();setTagHistory(history);setTagReview(undefined);setTagReviewMessage("Saved branch display history loaded for this review.");},[]);
  async function reviewInstalledTags(){
    if(demo||!canManageBranch||!branchCode||tagHistory===null||tagReviewBusy)return;
    const scope=tagScope,session=getPtgAppSessionId(),snapshot=queue,generation=++tagGeneration.current;
    const offers=snapshot.filter(p=>p.registry_offer_id&&p.registry_branch_code===branchCode);
    if(!session||session!==tagSession.current||!offers.length||offers.length>50){setTagReviewMessage("Use the same authorized session and select 1–50 verified current central offers.");return;}
    setTagReviewBusy(true);setTagReview(undefined);setTagReviewMessage("");
    try{await verifyCentralQueue(offers);if(tagGeneration.current!==generation||tagScopeRef.current!==scope||getPtgAppSessionId()!==session||queueRef.current!==snapshot)throw Error("Session, branch or queue changed. Start a new review.");const rows=compareInstalledTags(tagHistory,offers,branchCode,philippineToday());setTagReview({scope,queue:snapshot,rows});setTagReviewMessage("Reviewed only the supplied records and explicitly selected, reverified current offers. No queue changes.");}catch(e){setTagReviewMessage(e instanceof Error?e.message:"Review unavailable.");}finally{setTagReviewBusy(false);}
  }
  const priceChangeCards=[["newToday","Offers starting today"],["expiringToday","Expiring today"],["expiringTomorrow","Expiring tomorrow"],["conflicts","Conflicting prices"],["replacements","Tags for replacement"]] as const;
  return (
    <main className="ptg-main legacy-ptg-main" data-demo={demo || undefined}>

      {demo ? <section className="legacy-branch-tools ptg-print-hide" aria-label="Demo workspace">
        <div className="legacy-tools-heading"><strong>DEMO · SAMPLE PRODUCTS ONLY</strong><a href={withBasePath("/login/")}>Exit demo</a></div>
        <p>Search fictional products, try the print formats, and print or save sample tags as PDF.</p>
      </section> : systemRole !== "SYSTEM_ADMIN" && <section className="legacy-branch-tools ptg-print-hide">
        <div className="legacy-tools-heading"><strong>BRANCH TOOLS</strong><span className="legacy-tools-account"><LogoutButton /><small>{username} · {branchCode} — {legacyRole || systemRole.replaceAll("_", " ")}</small></span></div>
        <nav>
          {canManageBranch && <a href={withBasePath("/change-password/")}>CHANGE PASSWORD</a>}
          {canManageBranch && legacyRole.trim().toUpperCase() === "BRANCH MANAGER" && <a href={withBasePath("/admin/accounts/")}>ACCOUNT ADMINISTRATION</a>}
          {canManageBranch && <a href={withBasePath("/price-memos/import")}>IMPORT PRICE MEMOS</a>}
        </nav>
      </section>}

      <div className={"legacy-search-workflow ptg-print-hide" + (hasQueuedProducts ? "" : " legacy-empty-queue-workflow")}>
        <section className="legacy-search-card">
          <h2>Select Product</h2>
          <div className="legacy-search-fields">
            <form onSubmit={submitSearch} className="legacy-search-form">
              <label htmlFor="legacy-product-search">SEARCH PRODUCT</label>
              <div><input id="legacy-product-search" value={term} onChange={event => setTerm(event.target.value)} placeholder="Search brand, model, barcode, description..." aria-label="Search brand, model, barcode, description" /><button type="submit" disabled={submittingSearch} aria-busy={submittingSearch}>{submittingSearch ? "SEARCHING…" : searchFailed && matchesCurrentSearch ? "RETRY" : "SEARCH"}</button></div>
            </form>
            {inventoryEnabled && <div className="legacy-search-filters">
              <label className="legacy-stock-filter"><input type="checkbox" checked={inStock} onChange={event => {
                setInStock(event.target.checked);
                void loadProducts(term, 1, event.target.checked, memoFilter, campaign, showSubdealer);
              }} /> In stock only</label>
              <label className="legacy-stock-filter"><input type="checkbox" checked={memoFilter === "regular"} disabled={showSubdealer}
                onChange={event => changeMemoFilter(event.target.checked ? "regular" : "all")} /> Regular memos only</label>
              <label className="legacy-stock-filter"><input type="checkbox" checked={memoFilter === "promotion"} disabled={showSubdealer}
                onChange={event => changeMemoFilter(event.target.checked ? "promotion" : "all")} /> Promotion memos only</label>
              {!demo && usesEdgeData && <>
                <label className="legacy-stock-filter"><input type="checkbox" checked={memoFilter === "regular-workbook"} disabled={showSubdealer}
                  onChange={event=>changeMemoFilter(event.target.checked?"regular-workbook":"all")} /> Regular workbook format</label>
                <label className="legacy-stock-filter"><input type="checkbox" checked={memoFilter === "kiosk-workbook"} disabled={showSubdealer}
                  onChange={event=>changeMemoFilter(event.target.checked?"kiosk-workbook":"all")} /> Kiosk workbook format</label>
              </>}
              {canSeeSubdealer && <label className="legacy-stock-filter ptg-subdealer-filter">
                <input type="checkbox" checked={showSubdealer} onChange={event => {
                  const enabled = event.target.checked;
                  setShowSubdealer(enabled);
                  if (enabled) {
                    // Subdealer is its own search mode rather than an
                    // additional campaign mixed with regular memo prices.
                    setMemoFilter("all");
                    setCampaign("");
                  }
                  if (!enabled) {
                    setQueue(items => items.filter(item => item.campaign !== "SUBDEALER"));
                    setActiveProduct(item => item?.campaign === "SUBDEALER" ? null : item);
                    setDetailProduct(item => item?.campaign === "SUBDEALER" ? null : item);
                  }
                  void loadProducts(term, 1, inStock,
                    enabled ? "all" : memoFilter, enabled ? "" : campaign, enabled);
                }} /> Subdealer prices
              </label>}
            </div>}
            {!demo && usesEdgeData && memoFilter === "promotion" && !showSubdealer && <label className="legacy-stock-filter">Promotion <select value={campaign} onChange={event => {
              setCampaign(event.target.value);
              void loadProducts(term, 1, inStock, "promotion", event.target.value, showSubdealer);
            }}><option value="">All promotions</option>{campaigns.map(name => <option key={name} value={name}>{name}</option>)}</select></label>}
            <div className="legacy-memo-info">
              <label>MEMO_ID<input readOnly value={memoLabel(currentMemo, activeProduct)} /></label>
              <label>PERIOD<input readOnly value={formatPromotionPeriod(currentMemo?.period)} /></label>
              <label>IMPORT_DATE<input readOnly value={currentMemo?.created_at ? new Date(currentMemo.created_at).toLocaleDateString("en-US") : ""} /></label>
            </div>
          </div>
        </section>

      <section className="legacy-results-panel ptg-print-hide">
        {dailyPriceCenterEnabled && showPriceCenter && <section id="ptg-daily-price-center" ref={priceCenterRef} style={{scrollMarginTop:120}} className="ptg-price-checks" aria-label="Daily Price Change Center">
          <h3 style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>Daily Price Change Center<button type="button" onClick={()=>setShowPriceCenter(false)}>Close</button></h3>
          <p>{currentAudit?"Reviewed matching search records":"Current search page only"} · {demo?"Fictional sample data":currentBranchLabel||"Authorized search scope"} · {reviewDay}. Counts are unique barcodes from loaded results, not a complete branch price audit. A new selling date does not certify a changed or approved price.</p>
          <p><button type="button" disabled={auditBusy||loading||searchFailed||(!demo&&!usesEdgeData)} onClick={()=>void reviewMatchingOffers()}>{auditBusy?"Reviewing…":"Review matching offers (up to 50)"}</button>{" "}{auditBusy&&<button type="button" onClick={()=>{auditAbort.current?.abort();auditAbort.current=null;setAuditBusy(false);setAuditMessage("Review cancelled.");}}>Cancel review</button>}{currentAudit&&<button type="button" onClick={()=>{setAudit(undefined);setAuditMessage("");}}>Return to current page</button>}</p>
          {auditMessage&&<p role="status">{auditMessage}</p>}
          {currentAudit&&<p><strong>{currentAudit.completeSearch?"All matching search rows loaded":"Partial matching search coverage"}</strong> · {currentAudit.offers.length} of {currentAudit.total} offer rows · {currentAudit.pages} page(s) · checked {new Date(currentAudit.checkedAt).toLocaleTimeString()}. Current searchable offers only, not all imported or future memo revisions. No price or queue changes.</p>}
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(135px,1fr))",gap:8}}>
            {priceChangeCards.map(([key,label])=><button key={key} type="button" aria-pressed={priceChangeView===key} onClick={()=>setPriceChangeView(key)} style={{padding:12,textAlign:"left",border:"1px solid #94a3b8",borderRadius:8,background:priceChangeView===key?"#e0ecff":"#fff",color:"#172b4d"}}>
              <span style={{display:"block",fontSize:12}}>{label}</span><strong style={{display:"block",fontSize:20}}>{key==="replacements"?(currentTagReview?currentTagReview.rows.filter(r=>r.status==="Review replacement").length:"Unavailable"):!dailyChanges?"Unavailable":dailyChanges[key].length}</strong>
            </button>)}
          </div>
          {priceChangeView==="replacements"?<div><p>Review confirmed physically displayed tag prices against explicitly selected current central offers. The print dialog cannot confirm that a tag was installed. No automatic queue changes.</p>{!demo&&displayTagTrackingEnabled&&branchCode?<DisplayTagTracker key={branchCode+"|"+systemRole} branchCode={branchCode} systemRole={systemRole} today={reviewDay} reviewRows={currentTagReview?.rows} onSavedHistory={applySavedTagHistory}/>:null}{!demo&&canManageBranch&&branchCode?<>{displayTagTrackingEnabled?null:<><label>Confirmed display history (JSON)<input type="file" accept=".json,application/json" disabled={tagReviewBusy} onChange={e=>void loadTagHistory(e.target.files?.[0])}/></label><button type="button" onClick={()=>{const example=[{branch:branchCode,barcode:"00000000",campaign:"Regular",remarks:"",installedOn:reviewDay,price:100,confirmed:false}];const url=URL.createObjectURL(new Blob([JSON.stringify(example,null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download="confirmed-display-history-template.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Download history template</button><p>Replace the fictional example with actual displayed tag records. Set confirmed to true only after physically checking each tag. The file is not uploaded or stored.</p></>}<button type="button" disabled={tagHistory===null||tagReviewBusy} onClick={()=>void reviewInstalledTags()}>{tagReviewBusy?"Verifying offers…":"Compare confirmed installed tags"}</button><p role="status">{tagReviewMessage}</p>{currentTagReview&&<div style={{overflowX:"auto"}}><table className="legacy-product-installment-table"><thead><tr><th>Barcode</th><th>Campaign / variant</th><th>Installed on</th><th>Displayed price</th><th>Verified current price</th><th>Review</th></tr></thead><tbody>{currentTagReview.rows.map(r=><tr key={r.key}><td>{r.barcode}</td><td>{r.campaign} · {r.variant}</td><td>{r.installedOn}</td><td>{peso(r.oldPrice)}</td><td>{r.newPrice===null?"Unavailable":peso(r.newPrice)}</td><td>{r.status}</td></tr>)}</tbody></table></div>}</>:<p>Branch Admin access and an assigned branch are required.</p>}</div>:!dailyChanges?<p>Search results are loading or unavailable.</p>:dailyChanges[priceChangeView].length?<div style={{overflowX:"auto"}}><table className="legacy-product-installment-table"><thead><tr><th>Barcode</th><th>Product / offer</th><th>Memo</th><th>Period</th><th>Tag price</th></tr></thead><tbody>
            {dailyChanges[priceChangeView].flatMap(group=>group.offers.map((p,i)=><tr key={group.barcode+":"+p.id+":"+i}><td>{p.barcode}</td><td><button type="button" className="legacy-product-detail-link" onClick={()=>openProductDetails(p)}>{p.brand} {p.model} · {p.campaign||"Regular"}</button></td><td>{memoLabel(memoInfo(p),p)}</td><td>{p.selling_starts_on||"—"} to {p.selling_ends_on||"—"}</td><td>{Number(p.tag_this)>0?peso(p.tag_this):"Unavailable"}</td></tr>))}
          </tbody></table></div>:<p>No matching barcodes in the loaded review scope.</p>}
        </section>}
        {message && <p className="legacy-status-message" role="status">{message}</p>}
        {!!visibleBrands.length && <div className="ptg-bulk-brand">
          <label htmlFor="ptg-bulk-brand-select" title="Add matching offers from the current search results page to your print queue. Other pages are not selected.">Add visible brand offers</label>
          <select id="ptg-bulk-brand-select" value={bulkBrand} onChange={event => setBulkBrand(event.target.value)}>
            <option value="">Choose a brand</option>
            {visibleBrands.map(brand => <option key={brand} value={brand}>{brand}</option>)}
          </select>
          <button type="button" disabled={!bulkBrand || !visibleBrands.includes(bulkBrand)} onClick={addVisibleBrand}>
            Add from this page
          </button>
        </div>}
        <div className="legacy-table-frame" aria-busy={loading}>
          <table className="legacy-products-table legacy-search-results-table">
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all visible products" checked={results.length > 0 && results.every(item => queue.some(queued => queued.id === item.id))} onChange={event => toggleVisible(event.target.checked)} /></th>
              <th>Barcode</th><th>Brand</th><th>Model</th><th>SRP</th><th>TAG THIS</th>{inventoryEnabled && <th className="ptg-available-qty">Available Qty</th>}<th>Status</th>
            </tr></thead>
            <tbody>
              {loading && !results.length ? <tr><td colSpan={inventoryEnabled ? 8 : 7} className="legacy-empty-row">Loading products…</td></tr> : results.length ? results.map(product => <tr key={product.id}
                className={product.campaign === "SUBDEALER" ? "ptg-search-subdealer" : product.campaign ? "ptg-search-promo" : undefined} onClick={event => {
                if (!(event.target as HTMLElement).closest("input,button,select")) setActiveProduct(product);
              }}>
                <td><input type="checkbox" aria-label={["Select", product.brand, product.model, memoInfo(product)?.memo_id].filter(Boolean).join(" ")} checked={queue.some(item => item.id === product.id)} onChange={event => toggleProduct(product, event.target.checked)} /></td>
                <td>{product.barcode}</td><td><strong>{product.brand || "—"}</strong></td><td><button className="legacy-product-detail-link" type="button" aria-haspopup="dialog"
                  aria-label={"View product details for " + (product.model || product.barcode)}
                  onClick={() => openProductDetails(product)}>{modelLabel(product)}</button><SearchOfferLabel product={product} /></td>
                <td className="ptg-srp-amount"><span className="ptg-search-offer-amount">{peso(product.srp)}</span></td>
                <td className="ptg-tag-this-amount"><span className="ptg-search-offer-amount">{peso(priceNow(product))}</span></td>
                {inventoryEnabled && <td className="ptg-available-qty">{searchStock.rows === results && typeof searchStock.quantities[product.barcode] === "number"
                  ? <button type="button" className="legacy-product-detail-link" aria-haspopup="dialog" aria-label={searchStock.quantities[product.barcode] + " units. Show stock by branch for " + (product.model || product.barcode)}
                    onClick={() => openSearchStock(product)}>{searchStock.quantities[product.barcode]?.toLocaleString("en-PH")}</button>
                  : <span title={searchStock.rows === results && searchStock.quantities[product.barcode] === null ? "Inventory unavailable" : "Loading inventory"}>{searchStock.rows === results && searchStock.quantities[product.barcode] === null ? "—" : "…"}</span>}</td>}
                <td><span className={"legacy-status-pill " + (displayStatus(product) === "YES" ? "eligible" : "")}>{displayStatus(product)}</span></td>
              </tr>) : searchFailed ? <tr><td colSpan={inventoryEnabled ? 8 : 7} className="legacy-empty-row">Search failed. Please retry.</td></tr> : <tr><td colSpan={inventoryEnabled ? 8 : 7} className="legacy-empty-row">No products found.</td></tr>}
              <BlankRows used={Math.max(1, results.length)} columns={inventoryEnabled ? 8 : 7} capacity={searchSize} />
            </tbody>
          </table>
        </div>
        <p className="legacy-result-count" role="status">{loading ? "Loading products…" : searchFailed ? "Search unsuccessful." : `Search Results ${firstResult}–${lastResult} of ${total}`}</p>
        <Pagination page={page} totalPages={totalPages} label="Product results" busy={loading} onPage={next => void loadProducts(searchQuery, next, inStock, memoFilter, campaign, showSubdealer)} />
      </section>

      {hasQueuedProducts && <section className="legacy-queue-panel ptg-print-hide">
        <h2>Selected Products / Print Queue</h2>
        <div className="ptg-batch-toolbar">
          <label><input type="checkbox" checked={batchPlannerEnabled} onChange={event => {
            setBatchPlannerEnabled(event.target.checked);
            if (event.target.checked) { setBatchDefaultFormat(format); setPrintPreferences({}); }
          }} /> Plan print formats and copies per product</label>
          {batchPlannerEnabled && <div className="ptg-batch-groups" aria-label="Print queue grouped by format">
            <label>Default print format <select value={batchDefaultFormat} onChange={event => {
              const next = event.target.value as FormatKey;
              setBatchDefaultFormat(next);
              setFormat(next);
            }}>{formats.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select></label>
            {plannedGroups.map(group => <button key={group.format} type="button"
              className={format === group.format ? "active" : ""}
              onClick={() => setPrintFormat(group.format)}>
              {formats.find(option => option.key === group.format)?.label || group.format}: {group.products} product(s) / {group.copies} tag(s)
            </button>)}
            <span role="status">Choose a format group before printing. Each group is a separate print job.</span>
            {!printable && <p role="alert">Selected AIRCON products require a supported capacity before printing.</p>}
            <small role="status">Selected: {formats.find(option => option.key === format)?.label}; {printReview.items} tag(s), {printReview.pages} estimated page(s).</small>
          </div>}
        </div>
        {queue.length > 0 && (() => {
          const details = summarizePrintQueue(queue);
          return <div className="ptg-queue-overview" aria-label="Queue by brand">
            <strong>Queued by brand</strong>
            <div className="ptg-queue-brand-chips">{details.brands.map(item => <span key={item.brand}>{item.brand}: {item.count}</span>)}</div>
            {details.sharedBarcodes.length > 0 && <p className="ptg-queue-duplicate-note">
              {details.sharedBarcodes.length} barcode(s) appear in multiple queued offers. This may be intentional for free-installation and unit-only prices; check each model before printing.
            </p>}
          </div>;
        })()}
        {(() => {
          const today = philippineToday();
          const needingReview = queue.filter(item => checkProductPrice(item, today).some(issue => issue.level === "warning")).length;
          return needingReview ? <p className="ptg-price-queue-note" role="status">
            {needingReview} selected product(s) have price warnings. Open the model details to review before printing; printing is not blocked.
          </p> : null;
        })()}
        <div className="legacy-table-frame">
          <table className="legacy-products-table">
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all queued products" checked={queue.length > 0} onChange={event => { if (!event.target.checked) { setQueue([]); setQueuePage(1); setActiveProduct(null); } }} /></th>
              <th>Barcode</th><th>Brand</th><th>Model</th><th>SRP</th><th>TAG THIS</th><th>Status</th>{batchPlannerEnabled && <th>Format / Copies</th>}
            </tr></thead>
            <tbody>
              {queueRows.length ? queueRows.map(product => <tr key={product.id} onClick={event => {
                if (!(event.target as HTMLElement).closest("input,button,select")) setActiveProduct(product);
              }}>
                <td><input type="checkbox" checked aria-label={"Remove " + product.model + " from print queue"} onChange={event => toggleProduct(product, event.target.checked)} /></td>
                <td>{product.barcode}</td><td><strong>{product.brand || "—"}</strong></td><td><button className="legacy-product-detail-link" type="button" aria-haspopup="dialog"
                  aria-label={"View product details for " + (product.model || product.barcode)}
                  onClick={() => openProductDetails(product)}>{modelLabel(product)}</button><MemoSummary product={product} /></td><td className="ptg-srp-amount">{peso(product.srp)}</td><td className="ptg-tag-this-amount">{peso(priceNow(product))}</td><td><span className={"legacy-status-pill " + (displayStatus(product) === "YES" ? "eligible" : "")}>{displayStatus(product)}</span></td>
                 {batchPlannerEnabled && <td className="ptg-queue-print-settings">
                   <label>Format
                     <select aria-label={"Print format for " + (product.model || product.barcode)}
                       value={printPreferences[product.id]?.format || batchDefaultFormat}
                       onChange={event => setPrintPreferences(previous => ({
                         ...previous, [product.id]: { format: event.target.value as FormatKey, copies: previous[product.id]?.copies || 1 },
                       }))}>{formats.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select>
                   </label>
                   <label>Copies
                     <input type="number" min="1" max="20" step="1"
                       aria-label={"Print copies for " + (product.model || product.barcode)}
                       value={printPreferences[product.id]?.copies || 1}
                       onChange={event => {
                         const copies = Number(event.target.value);
                         setPrintPreferences(previous => ({
                           ...previous, [product.id]: { format: previous[product.id]?.format || batchDefaultFormat,
                             copies: Number.isInteger(copies) && copies >= 1 && copies <= 20 ? copies : 1 },
                         }));
                       }} />
                   </label>
                 </td>}

              </tr>) : <tr><td colSpan={batchPlannerEnabled ? 8 : 7} className="legacy-queue-empty">No products selected for printing.</td></tr>}
              <BlankRows used={Math.max(1, queueRows.length)} columns={batchPlannerEnabled ? 8 : 7} />
            </tbody>
          </table>
        </div>
        <Pagination page={visibleQueuePage} totalPages={queueTotalPages} label="Print queue" onPage={setQueuePage} />
        <div className="legacy-queue-footer"><strong>Selected: {queue.length} product(s)</strong><button type="button" onClick={() => { setQueue([]); setQueuePage(1); setActiveProduct(null); }}>▤ CLEAR ALL</button></div>
      </section>}

      <section id="print-price-tags" className="legacy-preview-panel">
        <div className="legacy-preview-heading">
          <h2>Print Price Tags</h2>
            <div className="legacy-format-controls preview-format-controls"><strong>PRINT FORMAT</strong><div>{formats.map(option => <button key={option.key} type="button" disabled={batchPlannerEnabled} title={batchPlannerEnabled ? "Disable batch planning to change the global print format." : undefined} className={format === option.key ? "active" : ""} onClick={() => setPrintFormat(option.key)}>{option.label}</button>)}</div></div>
        </div>
        {logoMessage && <p className="legacy-status-message ptg-print-hide" role="status">{logoMessage}</p>}
        {!printable && <div className="legacy-format-notice" role="alert">
          Aircon requires a capacity of 1.0, 1.5, 2.0, 2.5, or 3.0 HP in the product description or model.
          Check or remove: {invalidAircon.map(product => product.model || product.barcode).join(", ")}.
        </div>}
        {printable && queue.length === 0 && <div className="legacy-preview-empty ptg-print-hide">Select products above to print price tags.</div>}
        {queue.length > 0 && <section className="ptg-print-preflight ptg-print-hide" aria-label="Print preflight summary">
          <strong>Print preflight — {printReview.items} product(s), {printReview.pages} estimated page(s)</strong>
          {invalidCentralFormat&&<p role="alert">Verified Payday payment terms require 1, 1/2 or 2x2 price-tag format. Other formats cannot preserve the printed terms yet.</p>}
          {printReview.problems.length ? <>
            <p>{printReview.problems.length} item check(s) need review. These are advisory checks, not a measured text-fit test. Review the actual print preview before printing.</p>
            <ul>{printReview.problems.slice(0, 6).map((issue, index) => <li key={issue.code + ":" + index}>
              <b>{issue.label}:</b> {issue.detail}
            </li>)}</ul>
            {printReview.problems.length > 6 && <p>Plus {printReview.problems.length - 6} more checks. Review each queued product in its details modal.</p>}
          </> : <p>No missing-price or obvious description-length warnings found. Check the browser print preview before printing.</p>}
        </section>}
        <div className="legacy-output-buttons ptg-print-hide">
          {!demo && <button type="button" className="refresh-logos" disabled={refreshingLogos} onClick={() => void refreshArtwork()}>{refreshingLogos ? "Refreshing…" : "↻ Refresh Logos"}</button>}
          {dailyPriceCenterEnabled && <button type="button" className="refresh-logos" aria-expanded={showPriceCenter} aria-controls="ptg-daily-price-center" onClick={() => setShowPriceCenter(open => !open)}>{showPriceCenter ? "✕ Hide Price Changes" : "▤ Daily Price Changes"}</button>}
          <button type="button" className="save-pdf" disabled={!queue.length || !printable || savingPdf || registryBusy} onClick={() => void saveTagsPdf()}>{savingPdf ? "Saving PDF…" : "▣ SAVE"}</button>
          <button type="button" className="print-tags" disabled={!queue.length || !printable || registryBusy || savingPdf} onClick={printTags}>▣ Print</button>
        </div>
      </section>
      </div>

        {printable && queue.length > 0 && <div className="ptg-print-preview">
          {format === "AIRCON" ? airconPages.map(({ brand, rows, key }) => <div className="legacy-print-sheet legacy-aircon-sheet" key={key}>
            <article className="ptg-aircon">
              <header className="ptg-aircon-header">
                {logos.header && <img src={artworkUrl("header")} alt="Price tag header artwork" />}
                {airconBrandArtwork(brand)
                  ? <img className="ptg-aircon-brand-logo" src={airconBrandArtwork(brand)} alt={brand} />
                  : <strong>{brand || "AIRCON"}</strong>}
              </header>
              <table className="ptg-aircon-products">
                <thead><tr><th>BC#</th><th>CAPACITY</th><th className="ptg-aircon-area-heading">RECOMMENDED<br />FLOOR AREA</th><th>MODEL</th><th>SRP</th><th>NOW PAY ONLY</th><th>SAVE</th></tr></thead>
                <tbody>{rows.map((product, index) => <tr key={airconSizes[index].hp}>
                  <td>{product?.barcode}</td><td>{airconSizes[index].hp.toFixed(1)} HP</td><td>{airconSizes[index].area}</td>
                  <td>{product && (product.description?.trim() || product.model)}</td>
                  <td>{product && peso(product.srp)}</td><td>{product && peso(priceNow(product))}</td>
                  <td>{product && peso(amount(product.srp) - priceNow(product))}</td>
                </tr>)}</tbody>
              </table>
              <div className="ptg-aircon-lower">
                <table><thead><tr><th>CREDIT CARD</th><th>12 MONTHS</th></tr></thead>
                  <tbody>{rows.map((product, index) => <tr key={airconSizes[index].hp}>
                    <td>{product && airconSizes[index].hp.toFixed(1) + " HP"}</td>
                    <td>{product && (amount(product.months_12) ? peso(amount(product.months_12) / 12) : "—")}</td>
                  </tr>)}</tbody>
                </table>
                <div className="ptg-aircon-footer">
                  {rows.filter(product => product !== null).every(product =>
                    /free.*(?:10\s*(?:ft|feet)).*installation|free.*installation.*10\s*(?:ft|feet)/i.test(product.remarks ?? "") &&
                    !/unit\s+only/i.test(product.remarks ?? ""),
                  ) && <strong>FREE INSTALLATION 1ST 10 FEET</strong>}
                  {logos.social && <img src={artworkUrl("social")} alt="Price tag footer artwork" />}
                </div>
              </div>
            </article>
          </div>) : sheets.map((sheet, sheetIndex) => <div className={"legacy-print-sheet" + (format === "TWO" ? " legacy-half-sheet" : format === "FOUR" ? " legacy-four-sheet" : compact ? " legacy-six-sheet" : "")} key={format + ":" + sheetIndex}>
          {sheet.map((product, copyIndex) => {
            const modelDescription = product.description?.trim() || product.model;
            const memo = memoInfo(product);
            const pay = priceNow(product);
            const savings = amount(product.srp) - pay;
            const hasCashPayment = product.has_cash_payment ?? (amount(product.cash_payment) !== 0);
            const term = !hasCashPayment
              ? Number(/\b(6|9|12|18|24)-MONTH CREDIT CARD ONLY\b/i.exec(product.remarks || "")?.[1] || 0) : 0;
            const termTotal = term ? amount(product["months_" + term as "months_6"]) : 0;
            const verifiedPayday=product.registry_payment_profile==="verified_payday_tag_this_v1";
            const priceCaption = verifiedPayday?"CARD / DEFERRED / CASH TERM / H.C.":termTotal ? `CREDIT CARD · ${term} MONTHS` : "CASH / STRAIGHT";
            if (compact) return <article className="ptg-compact-tag" key={product.id + ":" + copyIndex}>
              <header className="ptg-compact-header">
                {logos.header && <img src={artworkUrl("header")} className="ptg-compact-main-logo" alt="Price tag header artwork" />}
                {logos.promo && <img src={artworkUrl("promo")} className="ptg-compact-promo-logo" alt="Promo artwork" />}
              </header>
              <div className="ptg-compact-barcode">Barcode: <strong>{product.barcode}</strong></div>
              <div>Brand: <strong>{product.brand}</strong></div>
              <div className="ptg-compact-model">MODEL: <strong>{modelDescription}</strong></div>
              {!srpOnly && <div>SRP: <strong className={format === "SIX" && amount(product.srp) > 0 && pay > 0 && amount(product.srp) > pay ? "ptg-compact-srp-discounted" : undefined}>{peso(product.srp)}</strong></div>}
              {!srpOnly && <div className="ptg-compact-cash">{priceCaption}</div>}
              <div className="ptg-compact-pay">{termTotal && !srpOnly ? "PER MONTH:" : "PAY NOW:"} <strong>{peso(srpOnly ? product.srp : termTotal ? termTotal / term : pay)}</strong></div>
              {!srpOnly && <div className="ptg-compact-summary">
                <span>{endDate(memo?.period || "") ? "Valid Until: " + endDate(memo?.period || "") : ""}</span>
                <strong>SAVE: {peso(savings)}</strong>
              </div>}
              {logos.social && <div className="ptg-compact-footer"><img src={artworkUrl("social")} alt="Price tag footer artwork" /></div>}
            </article>;
            return <article className="legacy-price-tag" key={product.id + ":" + copyIndex}>
                {(logos.header || logos.promo) && <div className={"legacy-tag-header" + (logos.promo ? " legacy-tag-header-with-promo" : "")}>
                  {logos.header && <img src={artworkUrl("header")} alt="Price tag header artwork" />}
                  {logos.promo && <img className="legacy-tag-promo" src={artworkUrl("promo")} alt="Promo artwork" />}
                </div>}
                <div className="legacy-barcode-label">Barcode:</div><div className="legacy-barcode">{product.barcode}</div>
                <div className="legacy-brand-label">Brand:</div><div className="legacy-brand-value">{product.brand}</div>
                <div className="legacy-model-label">MODEL:</div><div className="legacy-model-value" style={{ fontSize: modelDescription.length > 90 ? 24 : modelDescription.length > 55 ? 30 : 38 }}>{modelDescription}</div>
                <div className="legacy-srp-label">SRP:</div><div className="legacy-srp">{peso(product.srp)}</div>
                <div className="legacy-cash" style={verifiedPayday?{fontSize:13,whiteSpace:"normal",lineHeight:1.05}:undefined}>{priceCaption}</div>
                <div className="legacy-pay-label">{verifiedPayday?"TAG THIS:":termTotal ? "TOTAL:" : "PAY NOW:"}</div><div className="legacy-pay-value">{peso(termTotal || pay)}</div>
                <div className="legacy-valid-until">{endDate(memo?.period || "") ? "Valid Until: " + endDate(memo?.period || "") : ""}</div>
                <div className="legacy-save-label">SAVE:</div><div className="legacy-save-value">{savings < 0 ? "−" : ""}{peso(Math.abs(savings))}</div>
                <div className="legacy-installment-logo"><span>{verifiedPayday?"0% INSTALLMENT: H.C. / CARD":"FOR INSTALLMENT: CREDIT CARD"}</span></div>
                <div className="legacy-installments">
                  {[6, 9, 12, 18, 24].map(months => {
                    const installmentTotal = amount(product["months_" + months as "months_6"]);
                    return <div className="legacy-installment-row" key={months}><span>{months} months:</span><strong>{installmentTotal ? peso(installmentTotal / months) + " / month" : "—"}</strong></div>;
                  })}
                </div>
                {logos.social && <div className="legacy-tag-footer"><img src={artworkUrl("social")} alt="Price tag footer artwork" /></div>}
              </article>;
          })}
          {Array.from({ length: tagsPerSheet - sheet.length }, (_, index) =>
            <div className="legacy-empty-print-slot" key={"empty-" + index} aria-hidden="true" />
          )}
          </div>)}
        </div>}
      {detailProduct && <AppDialog title={serialBranch ? "Available serial numbers" : showBranchStock ? "Stock by branch" : "Product details"} closeIcon busy={false} onClose={() => setDetailProduct(null)} pinned
        pinnedContent={!serialBranch && !showBranchStock && inventoryEnabled ? <p className="legacy-product-stock">
          <span><strong>Inventory quantity</strong>{" "}
            {stock ? <button type="button" className="legacy-product-detail-link" aria-label={stock.quantity + " units. Show stock by branch"}
              onClick={() => setShowBranchStock(true)}>{stock.quantity}</button>
              : <span role="status">{stockMessage || "Loading…"}</span>}
          </span>
          {showOwnBranchStock && stock && <span>
            <strong>{ownBranchLabel} qty</strong>{" "}
            {ownBranchStock?.canViewSerials === true && ownBranchQuantity != null
              ? <button type="button" className="legacy-product-detail-link"
                  aria-label={`${ownBranchLabel}: ${ownBranchQuantity} units. Show available serial numbers`}
                  onClick={() => openBranchSerials(ownBranchStock)}>{ownBranchQuantity}</button>
              : <span>{ownBranchQuantity ?? "Unavailable"}</span>}
          </span>}
        </p> : !serialBranch && showBranchStock ? <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", gap: "0.75rem" }}>
          <div><strong>Barcode</strong><br />{detailProduct.barcode}</div>
          <div style={{ overflowWrap: "anywhere" }}><strong>Description</strong><br />{detailProduct.description || detailProduct.model || "—"}</div>
          <div><strong>Total qty</strong><br />{stock?.quantity.toLocaleString("en-PH") ?? "—"}</div>
        </div> : null}>
        {serialBranch ? <>
          <p><button type="button" className="legacy-product-detail-link" onClick={() => setSerialBranch(null)}>
            {showBranchStock ? "← Stock by branch" : "← Product details"}
          </button></p>
          <p>{detailProduct.barcode} · {serialBranch.name}</p>
          {serials !== null && serialBranch.reportedAt && serialBranch.quantity !== serials.length && <p role="status">Reported quantity: {serialBranch.quantity}. Available serials on file: {serials.length}.</p>}
          {serialMessage ? <p role="alert">{serialMessage}</p> : serials === null ? <p role="status">Loading serial numbers…</p>
            : serials.length ? <>
              <table className="legacy-product-installment-table">
              <thead><tr><th>Serial number</th><th>Branch</th><th>Received</th></tr></thead>
              <tbody>{Array.from({ length: 10 }, (_, index) => {
                const item = serialPageItems[index];
                return item ? <tr key={item.branch + ":" + item.serial}><td>{item.serial}</td><td>{item.branch}</td><td>{item.receivedOn || "—"}</td></tr>
                  : <tr key={"empty-" + index} aria-hidden="true"><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>;
              })}</tbody>
              </table>
              <nav aria-label="Serial number pages" className="admin-actions">
                <button type="button" className="admin-button small secondary" disabled={serialPage === 1} onClick={() => setSerialPage(page => page - 1)}>Previous</button>
                <span role="status">Page {serialPage} of {serialPageCount}</span>
                <button type="button" className="admin-button small secondary" disabled={serialPage === serialPageCount} onClick={() => setSerialPage(page => page + 1)}>Next</button>
              </nav>
            </> : <p>No available serial numbers on file for this location.</p>}
        </> : showBranchStock ? <>
          <p><button type="button" className="legacy-product-detail-link" onClick={() => setShowBranchStock(false)}>← Product details</button></p>
          {availableBranches.length ? <table className="legacy-product-installment-table">
            <thead><tr><th>Branch code</th><th>Branch name</th><th>Qty</th></tr></thead>
            <tbody>{availableBranches.map(item => <tr key={item.code}><td>{item.locationCode ?? "—"}</td><td>{item.name}</td><td>
              {item.canViewSerials && (systemRole === "SYSTEM_ADMIN" || item.serialized)
                ? <button type="button" className="legacy-product-detail-link" aria-label={item.name + ": " + item.quantity + " units. Show serial numbers"}
                    onClick={() => openBranchSerials(item)}>{item.quantity}</button>
                : item.quantity}
            </td></tr>)}</tbody>
          </table> : <p>{stock?.branches ? "No locations have available stock." : stockMessage || (stock ? "Branch quantities are unavailable." : "Loading inventory…")}</p>}
        </> : <>
        {salesInsightsEnabled && <section className="ptg-product-insights ptg-print-hide" aria-label="Sales Tracker product insights">
          <strong>Sales Tracker · Product insights</strong>
          {insightsLoading ? <p role="status">Loading aggregated branch activity…</p>
            : insights ? <>
              <p><b>{insights.scope}</b> · {insights.recent.from} to {insights.recent.to}</p>
              <div className="ptg-product-insights-grid">
                <span><small>Stock units</small><strong>{insights.stockCoverage?.complete === true ? insights.quantity.toLocaleString("en-PH") : "Unavailable"}</strong></span>
                <span><small>Sold units (30 days)</small><strong>{insights.recent.units.toLocaleString("en-PH")}</strong></span>
                <span><small>Recorded transactions (30 days)</small><strong>{insights.recent.transactions.toLocaleString("en-PH")}</strong></span>
                <span><small>Last recorded sale</small><strong>{insights.recent.lastSaleDate || "No sales in period"}</strong></span>
              </div>
              <p role="status">{insights.stockCoverage?.complete === true
                ? "Inventory snapshot available for all " + insights.stockCoverage.linkedBranches
                  + " authorized branch(es)" + (insights.stockCoverage.latestReportedOn
                    ? " · Last reported " + insights.stockCoverage.latestReportedOn : "") + "."
                : insights.stockCoverage
                  ? "Stock unavailable: only " + insights.stockCoverage.trackedBranches + " of "
                    + insights.stockCoverage.linkedBranches
                    + " authorized branch(es) have inventory snapshots. Sales activity remains available."
                  : "Stock coverage could not be confirmed. Inventory quantity is hidden to avoid showing a misleading zero."}</p>
              <p>Read-only aggregated totals. No customer or Product Specialist identities are shared. Historical sales may not reflect later returns.</p>
            </> : <p role="status">{insightsMessage || "Aggregated activity is unavailable."} PTG prices and printing are unaffected.</p>}
        </section>}
        {(() => {
          const visible = visibleOffersForBarcode(detailProduct, [...results, ...comparableOffers], queue, {
            includeSubdealer: canSeeSubdealer && showSubdealer,
          });
          const warnings = [
            ...checkProductPrice(detailProduct, philippineToday()),
            ...reviewInstallments(detailProduct),
            ...reviewOfferConflicts(detailProduct, visible),
          ];
          return warnings.length ? <section className="ptg-price-checks" aria-label="Price review warnings">
            <strong>Price checks — review only</strong>
            <ul>{warnings.map(issue => <li className={issue.level === "warning" ? "warn" : "info"} key={issue.code}>{issue.text}</li>)}</ul>
          </section> : null;
        })()}
        {usesEdgeData && <p className="ptg-compare-status" role="status">
          {comparisonLoading ? "Checking currently searchable offers for the same barcode…" :
            comparisonMessage ? "Additional offer check unavailable: " + comparisonMessage + ". Visible offers are shown only." :
            comparisonPartial ? "Only the first 50 searchable offer rows were checked; results may be incomplete." :
            "Currently searchable same-barcode offers checked. Older replaced memo prices are not included."}
        </p>}
        <dl className="legacy-product-details">
          <dt>Brand</dt><dd>{detailProduct.brand || "—"}</dd>
          <dt>Full description</dt><dd>{detailProduct.description || detailProduct.model || "—"}</dd>
          <dt>Barcode</dt><dd>{detailProduct.barcode}</dd>
          {detailProduct.category && <><dt>Category</dt><dd>{detailProduct.category}</dd></>}
          {detailProduct.sub_category && <><dt>Subcategory</dt><dd>{detailProduct.sub_category}</dd></>}
          <dt>Remarks</dt><dd>{detailProduct.remarks || "N/A"}</dd>
          {!detailUnitOnly && <>
            <dt>SRP</dt><dd className="ptg-srp-amount">{peso(detailProduct.srp)}</dd>
            <dt>Tag This</dt><dd className="ptg-tag-this-amount">{peso(priceNow(detailProduct))}</dd>
            {canSeeCashPrice && amount(detailProduct.cash_payment) > 0 && amount(detailProduct.cash_payment) !== priceNow(detailProduct) &&
              <><dt>Cash price</dt><dd>{peso(detailProduct.cash_payment)}</dd></>}
          </>}
          <dt>Status</dt><dd>{displayStatus(detailProduct)}</dd>
          {detailMemo && <>
            <dt>Memo ID</dt><dd>{memoLabel(detailMemo, detailProduct) || "—"}</dd>
            <dt>Period</dt><dd>{formatPromotionPeriod(detailMemo.period) || "—"}</dd>
            <dt>Import date</dt><dd>{detailMemo.created_at ? new Date(detailMemo.created_at).toLocaleDateString("en-US") : "—"}</dd>
          </>}
          {detailProduct.campaign === "7MBDS" && detailProduct.selling_starts_on && detailProduct.selling_ends_on && <>
            <dt>Selling period</dt>
            <dd>{formatPromotionPeriod(detailProduct.selling_starts_on + " to " + detailProduct.selling_ends_on)}
              {detailProduct.early_print_only && <> · Early printing only</>}
            </dd>
          </>}
        </dl>
        {(() => {
          const memos = memoEntriesForOffer(detailProduct);
          return memos.length > 1 ? <section className="ptg-memo-references" aria-label="Loaded memo references">
            <h3>Memo references on this offer</h3>
            <p>These are references returned with the selected record, not a complete import or replacement history.</p>
            <ul>{memos.map((memo, index) => <li key={(memo.memo_id || "memo") + ":" + index}>
              <strong>{memoLabel(memo, detailProduct) || "Unnumbered memo"}</strong>
              {memo.period ? " · " + formatPromotionPeriod(memo.period) : ""}
              {memo.created_at ? " · Imported " + new Date(memo.created_at).toLocaleDateString("en-PH") : ""}
            </li>)}</ul>
          </section> : null;
        })()}
        {detailUnitOnly && <>
          <table className="legacy-product-installment-table legacy-price-comparison-table">
            <caption>Price options — selected memo</caption>
            <thead><tr><th scope="col">Price</th><th scope="col">Free installation</th><th scope="col">Unit only</th></tr></thead>
            <tbody>
              <tr><th scope="row">SRP</th><td className="ptg-srp-amount">{peso(detailProduct.srp)}</td><td className="ptg-srp-amount">{peso(detailUnitOnly.srp)}</td></tr>
              <tr><th scope="row">Tag This</th><td className="ptg-tag-this-amount">{peso(priceNow(detailProduct))}</td><td className="ptg-tag-this-amount">{peso(priceNow(detailUnitOnly))}</td></tr>
              {canSeeCashPrice && (amount(detailProduct.cash_payment) > 0 || amount(detailUnitOnly.cash_payment) > 0) &&
                <tr><th scope="row">Cash price</th><td>{amount(detailProduct.cash_payment) > 0 ? peso(detailProduct.cash_payment) : "—"}</td><td>{amount(detailUnitOnly.cash_payment) > 0 ? peso(detailUnitOnly.cash_payment) : "—"}</td></tr>}
            </tbody>
          </table>
          <button type="button" className="legacy-unit-only-queue-button" disabled={queue.some(item => item.id === detailUnitOnly.id)}
            onClick={() => toggleProduct(detailUnitOnly, true)}>
            {queue.some(item => item.id === detailUnitOnly.id) ? "Unit-only offer added to print queue" : "Add unit-only offer to print queue"}
          </button>
        </>}
        <InstallmentOfferTable product={detailProduct} caption={detailUnitOnly ? "Installment offer — Free installation" : "Installment prices"} />
        {detailUnitOnly && <InstallmentOfferTable product={detailUnitOnly} caption="Installment offer — Unit only" />}
        </>}
      </AppDialog>}
      <style jsx global>{`
        .app-dialog.app-dialog-pinned[open]{display:flex;flex-direction:column;overflow:hidden}
        .app-dialog-pinned > header{flex:none}
        .app-dialog-pinned-content{flex-basis:100%;min-width:0}
        .app-dialog-pinned-content .legacy-product-stock{margin:.25rem 0 0}
        .app-dialog-scroll{min-height:0;overflow-y:auto;overscroll-behavior:contain}
        .legacy-stock-filter{display:flex;align-items:center;gap:.4rem;color:#12366c;font-size:.85rem}
        .legacy-search-filters{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem 1rem}
        .legacy-search-filters .legacy-stock-filter{white-space:nowrap}
        .ptg-subdealer-filter{color:#653d8e;font-weight:700}
        .ptg-search-subdealer{background:#faf6ff!important}
        .ptg-search-subdealer .ptg-tag-this-amount{color:#653d8e!important}
        .legacy-product-stock{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem 1.5rem;padding:.65rem .85rem;background:#eef5ff;border-radius:7px}
        .legacy-product-detail-link{border:0;background:transparent;color:inherit;font:inherit;padding:0;text-align:left;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
        .legacy-product-stock .legacy-product-detail-link{font-size:1.5rem;font-weight:800;line-height:1.2;padding:0 .25rem}
        .legacy-product-detail-link:focus-visible{outline:2px solid #1d5bb6;outline-offset:3px}
        .legacy-product-details{display:grid;grid-template-columns:minmax(5.5rem,auto) minmax(0,1fr);gap:.65rem 1rem;margin:1rem 0 0;font-size:.9rem}
        .legacy-product-details dt{font-weight:700}
        .legacy-products-table td.ptg-srp-amount,.legacy-product-details .ptg-srp-amount{color:#b42318}
        .legacy-results-panel .ptg-search-promo .ptg-search-offer-amount{color:#DC2626;font-weight:700}
        .legacy-results-panel .ptg-search-offer-amount{white-space:nowrap}
        .legacy-products-table td.ptg-tag-this-amount,.legacy-product-details .ptg-tag-this-amount{color:#12366c;font-weight:800}
        .legacy-product-details dd{margin:0;overflow-wrap:anywhere;white-space:pre-line}
        .legacy-product-installment-table{width:100%;margin-top:1rem;border-collapse:collapse;font-size:.85rem;text-align:left}
        .legacy-product-installment-table caption{text-align:left;font-size:.9rem;font-weight:700;margin-bottom:.4rem}
        .legacy-product-installment-table th,.legacy-product-installment-table td{padding:.45rem;border-bottom:1px solid #dbe3ed}
        .legacy-product-installment-table thead{background:#f0f5fb}
        .legacy-price-comparison-table th,.legacy-price-comparison-table td{width:33.333%;white-space:normal}
        .legacy-price-comparison-table td.ptg-srp-amount{color:#b42318}
        .legacy-price-comparison-table td.ptg-tag-this-amount{color:#12366c;font-weight:800}
        .ptg-visible-offers,.ptg-memo-references{margin:12px 0;padding:10px 12px;border:1px solid #d9e3ef;border-radius:8px;background:#f8fbff;color:#274263;font-size:12px}
        .ptg-visible-offers h3,.ptg-memo-references h3{margin:0 0 5px;font-size:13px}
        .ptg-visible-offers p,.ptg-memo-references p{margin:0 0 9px;color:#526987;line-height:1.45}
        .ptg-memo-references ul{margin:0;padding-left:18px}
        .ptg-memo-references li{margin:4px 0}
        .ptg-visible-offer-scroll{max-width:100%;overflow-x:auto}
        .ptg-visible-offers table{width:100%;border-collapse:collapse;min-width:500px}
        .ptg-visible-offers :is(th,td){padding:7px 6px;text-align:left;border-bottom:1px solid #dce5ef}
        .ptg-visible-offers th{font-weight:700}
        .ptg-visible-offers td{overflow-wrap:anywhere}
        .ptg-compare-status{font-size:11px;color:#526c86;line-height:1.45;margin:8px 0}
        .ptg-offer-queued{display:block;color:#176042;font-size:10px;font-weight:700;margin-top:3px}
        .ptg-print-preflight{margin:10px 0;padding:10px 12px;border:1px solid #d7e4f0;border-radius:7px;background:#f4f8fc;color:#244769;font-size:12px;line-height:1.45}
        .ptg-print-preflight strong{font-size:13px}
        .ptg-print-preflight p{margin:6px 0}
        .ptg-print-preflight ul{margin:7px 0;padding-left:19px}
        .ptg-print-preflight li{margin:4px 0}
        .ptg-product-insights{margin:10px 0 14px;padding:12px;border:1px solid #cee0f3;border-radius:8px;background:#f4f9ff;color:#25486b;font-size:12px;line-height:1.5}
        .ptg-product-insights>strong{font-size:13px}
        .ptg-product-insights>p{margin:7px 0}
        .ptg-product-insights-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px}
        .ptg-product-insights-grid span{display:grid;gap:2px;min-width:0}
        .ptg-product-insights-grid small{font-size:11px;color:#66788f}
        .ptg-product-insights-grid strong{font-size:14px;color:#143b67}
        .ptg-bulk-brand{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin:4px 0 10px;font-size:12px}
        .ptg-bulk-brand label{font-weight:700}
        .ptg-bulk-brand select{min-width:125px;min-height:34px;padding:5px 8px;border:1px solid #c9d8ea;border-radius:5px;background:#fff;font-size:12px}
        .ptg-bulk-brand button{min-height:34px;padding:5px 10px;border:1px solid #225a9d;border-radius:5px;background:#eef5ff;color:#184c87;font-size:12px;font-weight:700;cursor:pointer}
        .ptg-bulk-brand button:disabled{opacity:.5;cursor:default}
        .ptg-queue-print-settings{white-space:nowrap;min-width:204px}
        .ptg-queue-print-settings label{display:inline-flex;flex-direction:column;gap:3px;margin-right:7px;vertical-align:middle;font-size:10px;color:#234b79;font-weight:700}
        .ptg-queue-print-settings select{width:116px!important;max-width:116px!important}
        .ptg-queue-print-settings input[type=number]{width:56px!important}
        .ptg-batch-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
                .ptg-batch-toolbar{display:grid;gap:8px;margin:8px 0 12px;padding:9px;border:1px solid #d6e3f3;border-radius:6px;background:#f8fbff;color:#164270;font-size:12px}
        .ptg-batch-toolbar>label{display:flex;align-items:center;gap:8px;font-weight:700}
        .ptg-batch-groups{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
        .ptg-batch-groups label{display:flex;align-items:center;gap:6px}
        .ptg-batch-groups button,.ptg-batch-groups select{min-height:32px;padding:4px 8px;border:1px solid #bdd2ea;border-radius:5px;background:white;color:#184a83;font:inherit;cursor:pointer}
        .ptg-batch-groups button.active{background:#164c94;color:white}
        .ptg-batch-groups [role=status]{flex-basis:100%;font-size:11px}
        .legacy-queue-panel .legacy-products-table select{max-width:125px;padding:5px;border:1px solid #bdd2ea;border-radius:4px;background:white;color:#173e73}
        .legacy-queue-panel .legacy-products-table input[type=number]{width:60px;padding:5px;border:1px solid #bdd2ea;border-radius:4px;background:white;color:#173e73}
        .ptg-queue-overview{display:grid;gap:6px;margin:8px 0 10px;color:#25486b;font-size:12px}
        .ptg-queue-brand-chips{display:flex;flex-wrap:wrap;gap:5px}
        .ptg-queue-brand-chips span{padding:4px 7px;border:1px solid #d6e2ef;border-radius:99px;background:#f2f7fc;color:#244969;font-size:11px}
        .ptg-queue-duplicate-note{margin:0;padding:8px 10px;border-radius:6px;background:#fff7e9;color:#795319;line-height:1.5}
        .ptg-price-queue-note{margin:0 0 10px;padding:10px 12px;border:1px solid #ead6a9;border-radius:6px;background:#fffaf0;color:#755215;font-size:12px;line-height:1.4}
        .ptg-price-checks{margin:10px 0 14px;padding:12px;border:1px solid #ead6a9;border-radius:8px;background:#fffaf0;color:#604815;font-size:12px}
        .ptg-price-checks>strong{display:block;margin:0 0 8px}
        .ptg-price-checks ul{margin:0;padding-left:20px}
        .ptg-price-checks li{margin:4px 0;line-height:1.5}
        .ptg-price-checks li.info{color:#365b80}
        .legacy-unit-only-queue-button{border:1px solid #2465c3;border-radius:5px;background:#eef5ff;color:#124a9c;padding:7px 12px;font-weight:700;cursor:pointer}
        .legacy-unit-only-queue-button:disabled{opacity:.65;cursor:default}
        .legacy-ptg-main{width:min(1500px,calc(100% - 20px));margin:0 auto;padding:8px 0 18px!important;color:#123b72;font-family:Arial,Helvetica,sans-serif}
        .legacy-branch-tools,.legacy-search-card,.legacy-results-panel,.legacy-queue-panel,.legacy-preview-panel{border:1px solid #dbe3ed;border-radius:6px;background:#fff}
        .legacy-branch-tools{margin-bottom:9px;padding:8px 10px}
        .legacy-tools-heading{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;color:#123b72;font-size:10px}
        .legacy-tools-account{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px 12px}
        .legacy-tools-account .secondary-button{height:26px;min-height:26px;margin:0;line-height:1}
        .legacy-tools-heading small{color:#71839a;font-size:9px}
        .legacy-branch-tools nav{display:flex;gap:6px;flex-wrap:wrap}
        .legacy-branch-tools a,.legacy-branch-tools button{display:inline-flex;align-items:center;min-height:24px;padding:0 9px;border:1px solid #2465c3;border-radius:4px;background:#fff;color:#124a9c;font-size:9px;font-weight:700;text-decoration:none}
        .legacy-branch-tools button:disabled{border-color:#d5dae2;color:#999;background:#f6f7f9}
        .legacy-search-workflow{--ptg-results-header-blue:#0647a7;display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);grid-template-areas:"search print" "results results" "queue queue";gap:10px}
        .legacy-search-workflow.legacy-empty-queue-workflow{grid-template-areas:"search print" "results results"}
        .legacy-search-card{grid-area:search}
        .legacy-results-panel{grid-area:results}
        .legacy-queue-panel{grid-area:queue}
        .legacy-preview-panel{grid-area:print}
        .legacy-search-card{padding:8px}
        .legacy-search-card h2,.legacy-queue-panel h2,.legacy-preview-heading h2{margin:0 0 6px;color:#0647a7;font-size:14px;font-weight:800}
        .legacy-search-fields{display:grid;grid-template-columns:minmax(0,1fr);gap:7px}
        .legacy-search-form>label,.legacy-format-controls>strong{display:block;margin-bottom:4px;color:#1d3e67;font-size:9px;font-weight:800}
        .legacy-search-form>div{display:grid;grid-template-columns:minmax(0,1fr) 90px;gap:5px}
        .legacy-search-form input{min-width:0;height:25px;padding:0 8px;border:1px solid #d3d8e0;border-radius:4px;background:#eaf4ff;color:#123b72;font:inherit;font-size:15px;font-weight:600}
        .legacy-search-form input::placeholder{color:#607b9e;font-size:13px;font-weight:400}
        .legacy-search-form button{height:27px;border:1px solid var(--ptg-results-header-blue);border-radius:4px;background:var(--ptg-results-header-blue);color:#fff;font-size:9px;font-weight:800}
        .legacy-format-controls>div{display:flex;gap:4px;flex-wrap:wrap}
        .legacy-format-controls button{min-width:62px;height:23px;padding:0 9px;border:1px solid #2465c3;border-radius:4px;background:#fff;color:#124a9c;font-size:9px;font-weight:800;cursor:pointer}
        .legacy-format-controls button.active{background:#0647a7;color:#fff}
        .legacy-format-controls button:hover:not(.active){background:#edf4ff}
        .legacy-memo-info{display:grid;grid-template-columns:1fr 1fr;gap:5px;padding:6px;border:1px solid #dbe3ed;border-radius:4px;background:#fbfcfe}
        .legacy-memo-info label{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:6px;color:#164a8a;font-size:9px;font-weight:800}
        .legacy-memo-info label:first-child{grid-column:1/-1}
        .legacy-memo-info input{min-width:0;width:100%;height:24px;padding:0 5px;border:1px solid #d8e0eb;border-radius:3px;background:#fff;color:#3e4c5d;font:inherit;font-size:9px}
        .legacy-products-table{width:100%;border-collapse:collapse;table-layout:fixed}
        .legacy-results-panel{padding:8px}
        .legacy-status-message{min-height:0;margin:0;padding:0 2px 5px;color:#536781;font-size:9px}
        .legacy-table-frame{border:1px solid #d6d6d6;overflow-x:auto}
        .legacy-products-table{font-size:9px;table-layout:fixed;width:100%;min-width:640px}
        .legacy-products-table thead{background:var(--ptg-results-header-blue);color:#fff}
        .legacy-products-table th{height:28px;padding:4px 6px;background:var(--ptg-results-header-blue);color:#fff;text-align:left;font-size:9px;font-weight:700;white-space:nowrap}
        .legacy-products-table th:first-child,.legacy-products-table td:first-child{width:36px;text-align:center}
        /* Queue uses its own explicit widths; original column indices assumed a Remarks column. */
        .legacy-queue-panel .legacy-products-table{min-width:1020px;table-layout:fixed}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(2){width:100px}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(3){width:110px}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(4){width:auto;min-width:280px}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(5){width:114px;white-space:nowrap;overflow:hidden;text-overflow:clip}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(6){width:118px;white-space:nowrap}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(7){width:78px}
        .legacy-queue-panel .legacy-products-table :is(th,td):nth-child(8){width:205px}
        .legacy-queue-panel .legacy-products-table:not(:has(.ptg-queue-print-settings)){min-width:820px}
        .legacy-queue-panel .legacy-products-table:not(:has(.ptg-queue-print-settings)) :is(th,td):nth-child(8){width:auto}
        /* Search results and queue omit Remarks; the queue has independent column sizing. */
        .legacy-results-panel .legacy-search-results-table{min-width:760px}
        .legacy-results-panel .legacy-search-results-table th:nth-child(2){width:12%}
        .legacy-results-panel .legacy-search-results-table th:nth-child(3){width:11%}
        .legacy-results-panel .legacy-search-results-table th:nth-child(4){width:35%}
        .legacy-results-panel .legacy-search-results-table th:nth-child(5),
        .legacy-results-panel .legacy-search-results-table th:nth-child(6){width:17%}
        .legacy-results-panel .legacy-search-results-table th:nth-child(7){width:8%}
        .legacy-results-panel .legacy-search-results-table:has(.ptg-available-qty) th:nth-child(4){width:27%}
        .legacy-results-panel .legacy-search-results-table:has(.ptg-available-qty) th:nth-child(5),
        .legacy-results-panel .legacy-search-results-table:has(.ptg-available-qty) th:nth-child(6){width:15%}
        .legacy-results-panel .legacy-search-results-table:has(.ptg-available-qty) th:nth-child(8){width:8%}
        .legacy-search-results-table .ptg-available-qty{text-align:center;font-variant-numeric:tabular-nums}
        .legacy-search-results-table .ptg-available-qty button{font-weight:800;text-decoration:underline}
        .legacy-products-table td{height:38px;padding:4px 6px;border-bottom:1px solid #d6d6d6;color:#143d75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .legacy-products-table td:nth-child(4),.legacy-products-table .legacy-product-detail-link{white-space:normal;overflow-wrap:anywhere}
        .legacy-results-panel .legacy-search-results-table :is(td:nth-child(5),td:nth-child(6)){white-space:nowrap}
        .legacy-products-table tbody tr:not(.legacy-blank-row){cursor:pointer}
        .legacy-products-table tbody tr:hover:not(.legacy-blank-row){background:#f5f8fc}
        .legacy-products-table td strong{font-weight:800}
        .legacy-products-table input{width:13px;height:13px;margin:0;accent-color:#0647a7}
        .legacy-empty-row,.legacy-queue-empty{text-align:center!important;color:#245291!important}
        .legacy-blank-row td{color:transparent!important}
        .legacy-status-pill{display:inline-block;min-width:28px;padding:3px 6px;border-radius:999px;background:#eee;color:#5a5a5a;font-size:8px;font-weight:800;text-align:center}
        .legacy-status-pill.eligible{background:#e7f6ec;color:#207345}
        .legacy-pagination{display:flex;align-items:center;justify-content:center;gap:4px;padding:6px 0 0;color:#3e526d;font-size:9px}
        .legacy-pagination button{width:30px;height:26px;border:1px solid #6ba9ff;border-radius:5px;background:#fff;color:#165aaa;font-size:15px}
        .legacy-pagination button:disabled{opacity:.4}
        .legacy-pagination label{display:flex;align-items:center;gap:4px}
        .legacy-pagination label input{width:42px;height:26px;border:1px solid #333;border-radius:4px;text-align:center;font-size:10px}
        .legacy-queue-panel{display:flex;flex-direction:column;min-height:285px;padding:8px}
        .legacy-queue-panel h2{margin-bottom:7px}
        .legacy-queue-footer{display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:auto;padding-top:7px;color:#143d75;font-size:9px}
        .legacy-queue-footer button{height:24px;padding:0 9px;border:0;border-radius:4px;background:#dedede;color:#425064;font-size:9px;font-weight:700}
        .legacy-preview-panel{display:flex;flex-direction:column;min-width:0;padding:8px}
        .legacy-preview-heading h2{margin-bottom:5px}
        .preview-format-controls{min-width:0;flex:1}
        .legacy-output-buttons{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;margin-top:auto;padding-top:8px}
        .legacy-output-buttons button{height:24px;padding:0 8px;border:0;border-radius:4px;color:#fff;font-size:8px;font-weight:800;white-space:nowrap}
        .legacy-output-buttons .refresh-logos{background:#e4effd;color:#124a9c;border:1px solid #8eb6e9}
        .legacy-output-buttons .save-pdf,.legacy-output-buttons .print-tags{background:#0647a7}
        .legacy-output-buttons button:disabled{opacity:.48;cursor:not-allowed}
        .legacy-format-notice,.legacy-preview-empty{margin-top:8px;padding:11px;border:1px solid #dbe3ed;border-radius:4px;background:#fbfcfe;color:#546981;font-size:10px}
        .legacy-result-count{margin:6px 0 0;text-align:center;font-size:9px}
        .ptg-print-preview{display:none}
        .legacy-print-sheet{box-sizing:border-box;display:grid;place-content:center;place-items:center;width:8.5in;height:11in;margin:0 auto 16px;background:#fff;page-break-after:always;break-after:page}
        .legacy-print-sheet:last-child{page-break-after:auto;break-after:auto}
        .legacy-price-tag{box-sizing:border-box;position:relative;display:grid;grid-template-columns:20fr 51fr 26fr 46fr 70fr 60fr 74fr 101fr 21fr;grid-template-rows:17fr 19fr 19fr 19fr 19fr 19fr 19fr 33fr 33fr 33fr 19fr 12fr 19fr 23fr 21fr 19fr 19fr 19fr 19fr 19fr 22fr 19fr 19fr 19fr 19fr 19fr 7fr 19fr 19fr 19fr 19fr 19fr 19fr 19fr;width:7.8in;height:10.4in;overflow:hidden;border:1px solid #003da5;background:#fff;color:#003da5;font-family:Arial,Helvetica,sans-serif}
        .legacy-tag-header{grid-column:1/10;grid-row:1/6}
        .legacy-tag-header,.legacy-tag-footer{position:relative;min-width:0;min-height:0;margin:4px;overflow:hidden}
        .legacy-tag-header img,.legacy-tag-footer img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;mix-blend-mode:multiply}
        .legacy-barcode-label{grid-column:7/8;grid-row:6;align-self:center;text-align:right;padding-right:5px;font-size:24px;font-weight:bold}
        .legacy-barcode{grid-column:8/9;grid-row:6;display:flex;align-items:center;justify-content:center;align-self:stretch;padding:0 4px;background:#d9d9d9;color:#555;font-size:24px;font-weight:bold}
        .legacy-brand-label{grid-column:1/3;grid-row:7;align-self:center;padding-left:6%;font-size:30px;font-weight:bold}
        .legacy-brand-value{grid-column:3/6;grid-row:7;align-self:center;font-size:34px;font-weight:bold}
        .legacy-model-label{grid-column:1/3;grid-row:8/10;align-self:start;padding:3px 0 0 6%;font-size:32px;font-weight:bold}
        .legacy-model-value{grid-column:3/10;grid-row:8/11;align-self:center;padding:0 4%;line-height:1.15;font-weight:bold;text-align:center;overflow-wrap:anywhere}
        .legacy-srp-label{grid-column:1/3;grid-row:11;align-self:center;padding-left:6%;font-size:24px;font-weight:bold}
        .legacy-srp{grid-column:3/6;grid-row:11;align-self:center;font-size:26px;font-weight:bold;text-decoration:line-through}
        .legacy-cash{grid-column:1/5;grid-row:13;align-self:center;padding-left:6%;font-size:19px;font-weight:bold}
        .legacy-pay-label{grid-column:1/5;grid-row:14/16;align-self:center;justify-self:end;margin-right:14px;font-size:35px;font-weight:bold;white-space:nowrap}
        .legacy-pay-value{grid-column:5/9;grid-row:14/16;display:flex;align-items:center;justify-content:center;background:#fff500;color:#003da5;font-size:68px;font-weight:900;white-space:nowrap}
        .legacy-valid-until{grid-column:5/9;grid-row:17;align-self:center;justify-self:stretch;overflow:visible;color:#003da5;font-size:20px;font-weight:700;text-align:center;white-space:nowrap}
        .legacy-save-label{grid-column:2/4;grid-row:18/20;align-self:center;padding-right:10px;font-size:24px;font-weight:bold;text-align:right}
        .legacy-save-value{grid-column:4/7;grid-row:18/20;align-self:center;font-size:44px;font-weight:bold;white-space:nowrap}
        .legacy-installment-logo{position:relative;grid-column:1/10;grid-row:20/22;display:flex;align-items:flex-start;justify-content:center;overflow:hidden;width:100%;height:100%}
        .legacy-installment-logo:before{content:"";position:absolute;top:10px;left:2%;right:2%;height:3px;background:#003da5}
        .legacy-installment-logo span{position:relative;z-index:1;padding:3px 16px 4px;border-radius:0 0 5px 5px;background:#003da5;color:white;font-size:18px;font-weight:bold}
        .legacy-installments{grid-column:2/9;grid-row:22/28;display:grid;grid-template-rows:repeat(5,minmax(0,1fr));align-items:center;padding:4px 3% 6px}
        .legacy-installment-row{display:grid;grid-template-columns:150px 1fr;align-items:center;gap:12px;color:#003da5;font-size:20px;font-weight:bold;white-space:nowrap}
        .legacy-installment-row span{text-align:right}
        .legacy-installment-row strong{font-weight:bold}
        .legacy-tag-header-with-promo img{width:78%;object-position:left center}
        .legacy-tag-header-with-promo img.legacy-tag-promo{inset:0 0 0 auto;width:20%;object-position:right center}
        .legacy-tag-footer{grid-column:1/10;grid-row:28/34}
        @media(max-width:1050px){.legacy-search-workflow{grid-template-columns:minmax(0,1fr);grid-template-areas:"search" "results" "queue" "print"}.legacy-search-workflow.legacy-empty-queue-workflow{grid-template-areas:"search" "results" "print"}}
        /* Display-only: let the available PTG pane width drive the layout, not
           the outer Branchline Workspace window (which has its own sidebar). */
        @media screen {
          .legacy-ptg-main{container-type:inline-size;font-size:14px;line-height:1.4;text-rendering:optimizeLegibility}
          .legacy-search-card,.legacy-results-panel,.legacy-queue-panel,.legacy-preview-panel{padding:12px}
          .legacy-search-card h2,.legacy-queue-panel h2,.legacy-preview-heading h2{font-size:17px;line-height:1.3}
          .legacy-tools-heading{font-size:13px}
          .legacy-tools-heading small{font-size:11px}
          .legacy-branch-tools a,.legacy-branch-tools button{min-height:32px;font-size:12px}
          .legacy-search-form>label,.legacy-format-controls>strong{font-size:12px}
          .legacy-search-form input{height:38px;font-size:16px}
          .legacy-search-form button{height:38px;font-size:12px}
          .legacy-search-form>div{grid-template-columns:minmax(0,1fr) minmax(92px,auto)}
          .legacy-format-controls button{min-width:72px;height:33px;padding:0 10px;font-size:11px}
          .legacy-search-filters{gap:9px 15px}
          .legacy-search-filters .legacy-stock-filter{font-size:13px}
          .legacy-search-filters input[type=checkbox]{width:16px;height:16px;flex:none}
          .legacy-memo-info{gap:7px;padding:9px}
          .legacy-memo-info label{font-size:11px}
          .legacy-memo-info input{height:32px;font-size:12px}
          .legacy-status-message,.legacy-result-count{font-size:12px}
          .legacy-products-table{min-width:900px;font-size:12px}
          .legacy-results-panel .legacy-search-results-table{min-width:760px}
          .legacy-products-table th{height:36px;font-size:11px;white-space:normal;line-height:1.25}
          .legacy-products-table td{height:45px;line-height:1.3}
          .legacy-products-table input{width:16px;height:16px}
          .legacy-status-pill{font-size:11px}
          .legacy-pagination{gap:7px;font-size:12px}
          .legacy-pagination button{width:35px;height:32px}
          .legacy-pagination label input{height:32px;font-size:13px}
          .legacy-queue-footer{font-size:12px}
          .legacy-queue-footer button{height:34px;font-size:12px}
          .legacy-output-buttons{gap:7px}
          .legacy-output-buttons button{min-height:34px;height:auto;padding:7px 10px;font-size:11px}
          .legacy-format-notice,.legacy-preview-empty{font-size:12px;line-height:1.45}
          .legacy-table-frame{max-width:100%;overscroll-behavior-x:contain}
          .legacy-products-table td:nth-child(4){overflow-wrap:anywhere}
        }
        @container (max-width:1020px){
          .legacy-search-workflow{grid-template-columns:minmax(0,1fr);grid-template-areas:"search" "results" "queue" "print"}
          .legacy-search-workflow.legacy-empty-queue-workflow{grid-template-areas:"search" "results" "print"}
        }
        @media screen and (max-width:600px){
          .legacy-ptg-main{width:calc(100% - 20px)}
          .legacy-search-card,.legacy-results-panel,.legacy-queue-panel,.legacy-preview-panel{padding:10px}
          .legacy-memo-info{grid-template-columns:minmax(0,1fr)}
          .legacy-memo-info label:first-child{grid-column:auto}
          .legacy-format-controls button{flex:1 1 92px}
          .legacy-output-buttons{justify-content:stretch}
          .legacy-output-buttons button{flex:1 1 130px}
        }
        @media print{
          .ptg-print-preview,.ptg-print-preview *{print-color-adjust:exact;-webkit-print-color-adjust:exact}
          [data-demo] .legacy-print-sheet{position:relative}
          [data-demo] .legacy-print-sheet::after{content:"DEMO ONLY • SAMPLE PRICES";position:absolute;bottom:.2in;left:0;right:0;text-align:center;color:#222;font:bold 12pt sans-serif}
          @page{size:letter ${format === "TWO" || format === "AIRCON" ? "landscape" : "portrait"};margin:0}
          html,body{margin:0!important;padding:0!important;background:#fff!important}
          body *{visibility:hidden!important}
          .ptg-print-preview,.ptg-print-preview *{visibility:visible!important}
          .ptg-print-preview{display:block!important;position:absolute!important;left:0!important;top:0!important;width:100%!important;margin:0!important;padding:0!important}
          .ptg-print-hide,.legacy-preview-heading,.legacy-format-notice,.legacy-preview-empty{display:none!important}
          .legacy-print-sheet{width:8.5in!important;height:11in!important;margin:0!important;padding:0!important;box-shadow:none!important}
          .legacy-half-sheet{grid-template-columns:repeat(2,5.07in);grid-template-rows:6.76in;gap:0;width:11in!important;height:8.5in!important}
          .legacy-half-sheet .legacy-price-tag{zoom:.65}
          .legacy-four-sheet{grid-template-columns:repeat(2,3.666in);grid-template-rows:repeat(2,4.888in);gap:0}
          .legacy-four-sheet .legacy-price-tag{zoom:.47}
          .legacy-four-sheet .legacy-tag-header-with-promo img.legacy-tag-promo{right:14px}
          .legacy-six-sheet{grid-template-columns:repeat(2,4.05in);grid-template-rows:repeat(3,calc(10.6in / 3));gap:0}
          .ptg-compact-tag{box-sizing:border-box;display:flex;flex-direction:column;gap:2px;width:100%;height:100%;padding:8px 10px;border:1px solid #003da5;color:#003da5;font:700 13px/1.15 Arial,sans-serif;overflow:hidden}
          .ptg-compact-header{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:0 0 68px;min-height:0;border-bottom:2px solid #003da5}
          .ptg-compact-header img{display:block;min-width:0;height:100%;object-fit:contain;mix-blend-mode:multiply}
          .ptg-compact-main-logo{flex:1;width:0;object-position:left center}
          .ptg-compact-promo-logo{flex:0 0 26%;width:26%;margin-left:auto;object-position:right center}
          .ptg-compact-barcode{text-align:right;font-size:11px}
          .ptg-compact-barcode strong{display:inline-block;min-width:8em;padding:1px 5px;background:#e1e4e8;color:#344761;text-align:center;white-space:nowrap;print-color-adjust:exact;-webkit-print-color-adjust:exact}
          .ptg-compact-model{display:flex;gap:5px;min-height:38px;align-items:start}
          .ptg-compact-model strong{flex:1;text-align:center;overflow-wrap:anywhere}
          .legacy-six-sheet .ptg-compact-srp-discounted{text-decoration-line:line-through;text-decoration-thickness:2px;text-decoration-color:currentColor;text-decoration-skip-ink:none}
          .ptg-compact-cash{font-size:10px}
          .ptg-compact-pay{display:grid;grid-template-columns:30% minmax(0,1fr);align-items:center;justify-items:start;gap:6px;white-space:nowrap}
          .ptg-compact-pay strong{background:#fff500;padding:2px 6px;font-size:30px;print-color-adjust:exact}
          .ptg-compact-summary{display:flex;justify-content:space-between;gap:6px;font-size:11px}
          .ptg-compact-footer{position:relative;width:100%;margin: auto 0 0;flex:0 0 90px}
          .ptg-compact-footer img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain;object-position:center bottom;mix-blend-mode:multiply}
          .legacy-aircon-sheet{width:11in!important;height:8.5in!important}
          .ptg-aircon{width:10.4in;color:#003da5;font:700 14px/1.2 Arial,sans-serif}
          .ptg-aircon-header{height:1.15in;display:flex;align-items:center;justify-content:space-between;border:1px solid #003da5;padding:8px 16px}
          .ptg-aircon-header img{width:76%;height:100%;object-fit:contain}
          .ptg-aircon-header .ptg-aircon-brand-logo{width:20%;margin-left:auto;object-fit:contain;mix-blend-mode:multiply}
          .ptg-aircon-header strong{margin-left:auto;font-size:25px}
          .ptg-aircon table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:center}
          .ptg-aircon th,.ptg-aircon td{border:1px solid #003da5;padding:4px;overflow-wrap:anywhere}
          .ptg-aircon th{background:#003da5;color:#fff;print-color-adjust:exact}
          .ptg-aircon-products tbody tr{height:.68in}
          .ptg-aircon-products .ptg-aircon-area-heading{width:15%;white-space:nowrap;overflow-wrap:normal;font-size:.94em}
          .ptg-aircon-products :is(th,td):nth-child(4){width:28%}
          .ptg-aircon-lower{display:grid;grid-template-columns:1fr 2fr;min-height:1.75in}
          .ptg-aircon-footer{display:grid;grid-template-rows:auto 1fr;place-items:center;border:1px solid #003da5;padding:8px}
          .ptg-aircon-footer img{max-width:100%;height:1.1in;object-fit:contain}
          .legacy-half-sheet .legacy-price-tag:first-child:has(+ .legacy-price-tag){border-right:0!important}
          .legacy-price-tag{width:7.8in!important;height:10.4in!important;border:1px solid #003da5!important}
          .legacy-tag-header img,.legacy-tag-footer img{print-color-adjust:exact;-webkit-print-color-adjust:exact}
        }
      `}</style>
    </main>
  );
}



